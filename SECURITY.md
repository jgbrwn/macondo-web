# Security

## Reporting

Please report vulnerabilities privately with GitHub's **Report a vulnerability** (Security → Advisories) on this
repository, not in public issues. Problems in Macondo itself (the engine or the app) belong upstream at
https://github.com/domino14/macondo.

## Design

- **No accounts, no cookies, nothing personal on the server.** Settings, the library and open games stay in the
  visitor's browser (localStorage, IndexedDB, Cache Storage). The Worker removes any `Set-Cookie`.
- **Every page is cross-origin isolated** (COOP `same-origin`, COEP `require-corp`, CORP `same-origin`) with a strict
  CSP: scripts only from the site itself (`'wasm-unsafe-eval'` for WebAssembly, no `eval`), `connect-src 'self'`,
  `frame-ancestors 'none'`. Nothing is loaded from another origin.
- **The Woogles relay** (`/api/`) passes only an allowlist of read-only methods, POST with a JSON body of at most
  16 KB, from this site's own pages (Origin / Sec-Fetch-Site checks), rate-limited per IP, without cookies or
  credentials either way.
- **The explainer relay** (`/explain/`) holds the site's model key as a Worker secret (never sent to browsers);
  allowlisted models only, capped tokens, per-IP rate limits and daily quotas, and a global daily budget. Keys that
  visitors bring are passed through to their provider and neither logged nor stored.
- **Supply chain**: upstream bundles are checked against the release's SHA-256 (and the pinned one in
  `upstream.lock`); tar entries with absolute or `..` paths are refused; GitHub Actions are pinned by commit SHA; a
  new version is end-to-end tested on the live site before it's served, and every version stays available for a
  rollback.
- **Secrets** live only in Cloudflare (Worker secrets) and CI secrets of a private deployment repository, never here.
