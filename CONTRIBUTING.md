# Contributing

Thanks for helping! A few things to know:

- **Macondo itself is upstream.** Engine, rules, analysis and the app's UI are
  [domino14/macondo](https://github.com/domino14/macondo); fixes there help everyone (the desktop app and Woogles'
  analysis board too). This repository is the hosting around it.
- **Changes to upstream code** go in `patches/` as small `git format-patch` files, each meant to be offered upstream
  and dropped once upstream has it. They must apply to the pinned release and to upstream's master
  (`scripts/build-from-source.sh <ref>` applies them in order, skipping one whose commit, the `From` line of its
  file, upstream has merged as is). Follow upstream's style (its `CLAUDE.md`).
- **The Worker** (`worker/`): `npm ci && npx tsc && npx vitest run`. Keep the security properties in
  [SECURITY.md](SECURITY.md): same-origin only, allowlists, limits, no cookies, no secrets in code.
- **End to end** (`test/`): `npm ci && npx playwright install --with-deps chromium webkit && BASE=<a deploy> npx playwright test` (Chrome and Safari's WebKit, computer and phone; CI runs Chrome's only).
- Commits: one change each, saying why. By contributing you agree your work is licensed GPL-3.0-or-later.
