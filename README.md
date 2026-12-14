# macondo-web

**[Macondo](https://github.com/domino14/macondo)**, the crossword board game analyzer (the engine behind
[Woogles.io](https://woogles.io)'s bots and analysis), **in your browser**, hosted on Cloudflare.

It is Macondo's own desktop app (the one in its releases), built by upstream for the browser: the Zig engine as
WebAssembly in Web Workers, the app's Go side as WebAssembly, the same React frontend. Every search (sims, reads,
endgames, pre-endgames, game analysis) runs on **your** device; the server only hands out files. This repository is
the part around it: a Cloudflare Worker that serves the app and the lexica, relays the few read-only Woogles calls a
page on another site can't make, makes it an installable app that works offline, and keeps it on upstream's latest
release.

```
 Browser                                           Cloudflare (this repo's Worker)
 ├─ the app (React)  ── upstream's, unchanged ──── /            the page (current version)
 ├─ gui.wasm         ── games, rules, records      /v/<tag>/    a version's files (R2, cached, immutable)
 ├─ macondo-zig.wasm ── every search, in threads   /lexica/     NWL23, CSW24 and Woogles' other lexica (R2 mirror)
 └─ service worker   ── offline, opening .gcg      /api/        allowlisted read-only Woogles API calls
```

## Use it

- Open the site, **New game** (NWL23 by default; CSW24 and Woogles' other lexica in the list), or **Load** a game: a
  Woogles game's URL or id, a cross-tables game, a GCG or CGP file, a player's name.
- Links: `/woog/<game id>?turn=12` (or `/game/…`, `/anno/…`) opens a Woogles game; `/?gcgUrl=…` a GCG on this site.
- **Install it** (the browser's *Install app* / *Add to Home Screen*): it then opens `.gcg` and `.cgp` files, takes
  Woogles links shared to it, and works offline once you've used it.
- Phones get the phone layout: the board across the screen, the panels in tabs under it.

What the browser version leaves out, for now (all upstream's choices, see its `gui/web/README.md`): the library of
kept analyses, volunteering, value nets and the AI explainer. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Run your own

See [docs/DEPLOY.md](docs/DEPLOY.md). In short: an R2 bucket, `scripts/fetch-upstream.sh` +
`scripts/upload-version.sh`, `scripts/sync-lexica.sh`, then `wrangler deploy` with your own config.

## Layout

| Path | What |
|---|---|
| `worker/` | The Cloudflare Worker (`src/`) and the site's own static files (`public/`: service worker, web app manifest, icons) |
| `scripts/` | Fetch and check an upstream release, build from upstream source (with `patches/`), upload to R2, mirror lexica |
| `patches/` | Changes to upstream carried here until upstream has them (each also offered upstream) |
| `test/` | End-to-end tests (Playwright; computer and phone) against a deploy |
| `upstream.lock` | The upstream release pinned, and its bundle's SHA-256 |

## Security

No accounts, no cookies, nothing about you on the server: settings and work stay in your browser. The page is
cross-origin isolated with a strict Content Security Policy (scripts only from this site); the Woogles relay passes
only an allowlist of read-only calls, from this site's pages, rate-limited per IP. Report problems privately via
GitHub's security advisories on this repository.

## License

GPL-3.0-or-later, as Macondo. Macondo is by César Del Solar and its contributors; this project is independent and not
affiliated with or endorsed by Woogles.io, NASPA or Collins. Lexica are Woogles' files, served under their terms.
