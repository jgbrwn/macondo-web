# Deploying your own

1. A Cloudflare account on Workers Paid (rate limiting; R2 for the 35 MB `gui.wasm`, over static assets' 25 MiB).
2. `wrangler r2 bucket create <bucket>`.
3. `scripts/fetch-upstream.sh` (the pinned release, checked) then
   `BUCKET=<bucket> scripts/upload-version.sh build/<tag>`; `BUCKET=<bucket> scripts/sync-lexica.sh`.
4. Copy `worker/wrangler.jsonc` outside this repository, set your account, bucket and domain (paths to `src/` and
   `public/` relative to it), and `wrangler deploy --config <yours>`.
5. Upgrades: upload a new version, test it at `/v/<tag>/web.html`, then make it current:
   `wrangler r2 object put <bucket>/current --file <file with the tag> --remote`. Rollback is the same with the old tag.

The page needs nothing else: no secrets. The Worker serves `/` from the version in R2's `current` (else
`CURRENT_VERSION`), or a fixed `PIN_VERSION` (a staging site).
