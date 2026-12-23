# Launch Checklist

Deployment, discoverability, and console verification steps for Project Shovel.
GitHub Pages is the only host. It cannot set custom response headers, so the
controls below rely on meta tags in every HTML page and on `robots.txt`.

## Deployment

1. Confirm the repository Pages source is **GitHub Actions** and the
   `github-pages` environment exists.
2. Push to `main` (or a tag) and confirm the `deploy` workflow succeeds.
3. The site is served from the project Pages base path:
   `https://seanm03.github.io/project-shovel/`.
4. Verify the base-path build output before launch:
   * `web/dist` contains no `sitemap.xml`, no `.map` source maps, no git
     metadata, and no repository URLs.
   * Production assets contain no `console.log`, `console.debug`, or
     `console.info` calls.
   * Every built asset URL and app route carries the `/<repo>/` base path; the
     only relative links are on the landing page and the 404 page, which
     resolves its home link from `import.meta.env.BASE_URL`.

## Meta tags and crawler controls

GitHub Pages cannot set `X-Robots-Tag`, CSP, or `Referrer-Policy` headers, so
response-header checks (including `curl.exe -sI`) are **not applicable**. The
meta tags and `robots.txt` are the controls.

```powershell
curl.exe -s https://seanm03.github.io/project-shovel/random/ | Select-String 'Content-Security-Policy','noindex','no-referrer'
curl.exe -s https://seanm03.github.io/project-shovel/404.html | Select-String 'Content-Security-Policy','noindex','no-referrer'
curl.exe -s https://seanm03.github.io/project-shovel/robots.txt
```

Confirm:

* [ ] Every HTML page (`/`, `/random/`, `/group/`, `/404.html`) carries the CSP,
  `noindex, nofollow`, and `no-referrer` meta tags before any script/style/link.
* [ ] `robots.txt` lists `Google-Extended`, `GPTBot`, `OAI-SearchBot`,
  `ClaudeBot`, `Claude-SearchBot`, `PerplexityBot`, `CCBot`,
  `Applebot-Extended`, and `__usage_ai-training` with `Disallow: /`, and has no
  wildcard disallow for Googlebot or Bingbot.
* [ ] No `sitemap.xml` exists anywhere in the deployed site.
* [ ] `robots.txt` scope limitation: crawlers read `robots.txt` only at the
  origin root, so on the `github.io` project path the meta `noindex` is the
  effective control. A custom domain is recommended if an origin-root
  `robots.txt` is required.

## Search and AI console steps

* [ ] Google Search Console: verify `https://seanm03.github.io/project-shovel/`
  (HTML file/tag method for a `github.io` property; DNS verification needs a
  custom domain) and confirm URL Inspection shows `noindex`.
* [ ] Google Search Console: **Settings -> Search generative AI -> Exclude my
  site's links and content from Search generative AI features**.
* [ ] Bing Webmaster Tools: verify the site and rely on `noindex`; add
  page-level AI Grounding and AI Training preferences when they take effect in
  2027 (block URLs / permanent removal procedures kept ready).
* [ ] Confirm Issues, Discussions, Wiki, and Projects are disabled, no Releases
  or Packages are published, and repository description/topics stay neutral.
* [ ] Enable CodeQL default setup, secret scanning with push protection,
  Dependabot alerts/security updates, dependency review, and branch protection
  on `main` with required checks `rust`, `wasm`, and `web`.

## Post-launch spot checks

Treat these as smoke tests, not proof of exclusion. Repeat at 48 hours, one
week, and one month after launch.

* [ ] `site:seanm03.github.io/project-shovel` returns no hosted pages (or only
  excluded results in Search Console).
* [ ] GitHub repository search and code search checks are reviewed.
* [ ] Manual AI-surface spot checks: Google AI Overviews / AI Mode / Gemini,
  Bing Copilot, ChatGPT Search, Perplexity, and Claude.
* [ ] Software Heritage / GitHub Archive Program presence is noted; public
  forks and archives cannot be recalled.

## Emergency response

1. Fix the meta robots tag and `robots.txt` first and redeploy.
2. Use Google Temporary Removals (about six months), then keep `noindex` or
   return 404/410; use Bing Block URLs (90 days), then permanent controls.
3. If needed, take the hosted site offline or change the repository to private
   (public forks and archives remain).
