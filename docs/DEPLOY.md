# Deploy your own macondo-web

About 20 minutes, on your own Cloudflare account. You end up with Macondo at `https://<your domain>/`, every search
running in your visitors' browsers, and Cloudflare doing almost nothing (serving files), so it costs close to nothing.

## What you need

- A **Cloudflare account** on **Workers Paid** ($5/month): rate limiting, Durable Objects (the explainer's quotas),
  and R2. (R2's free tier covers this: a version is about 60 MB, the lexica with their word maps and alpha DAWGs about 440 MB.)
- A **domain on Cloudflare** for the site (or use the free `<name>.<you>.workers.dev`).
- On your computer: **Node 22.19+**, `git`, `curl`, `python3`, a POSIX shell. To build from source (only if you
  carry patches, as this repository does): **Zig 0.17.1**, **Go** (upstream's `go.mod` version or newer).
- A Cloudflare **API token** (Dashboard → My Profile → API Tokens → Create Token → Custom) with: Account · Workers
  Scripts: Edit, Workers R2 Storage: Edit, Account Analytics: Read, Account Settings: Read; Zone · Workers Routes:
  Edit and DNS: Edit for your domain. Or just run `npx wrangler login` instead.

## 1. Get the code

```sh
git clone https://github.com/jgbrwn/macondo-web && cd macondo-web
(cd worker && npm ci)
export CLOUDFLARE_API_TOKEN=...      # or: (cd worker && npx wrangler login)
export CLOUDFLARE_ACCOUNT_ID=...     # Dashboard → Workers & Pages → Account ID
alias wr='npx --prefix worker wrangler'
```

## 2. Your config (kept out of this repository)

Copy the example and edit it: your Worker name, bucket, domain.

```sh
mkdir -p ../my-macondo && cp worker/wrangler.jsonc ../my-macondo/wrangler.jsonc
```

In `../my-macondo/wrangler.jsonc` set:

- `"main": "../macondo-web/worker/src/index.ts"` and `assets.directory`: `"../macondo-web/worker/public"` (paths
  are relative to the config file);
- `"account_id"`, the bucket name in `r2_buckets`;
- your domain: `"routes": [{ "pattern": "macondo.example.com", "custom_domain": true }]`;
- `vars`: `DEFAULT_LEXICON` (`NWL23` or `CSW24`, …), `CURRENT_VERSION` (a fallback; see step 4);
- rate limits (`ratelimits`, per IP per minute) if you want them stricter.

## 3. Storage

```sh
wr r2 bucket create macondo-web
WRANGLER="npx --prefix $PWD/worker wrangler" BUCKET=macondo-web sh scripts/sync-lexica.sh
```

`sync-lexica.sh` mirrors Woogles' lexica (all of those Macondo lists: NWL23, CSW24, NWL20, CSW21, ECWL, FRA24,
RD29, NSF25, DISC2, FILE2017, OSPS50) into R2, with each one's compressed word map where Woogles has one
(`<NAME>.wmp.zst`: the engine reads it, which makes sims several times faster; a device gets only those that fit its
memory) and its alpha DAWG (`<NAME>.kad`, which a WordSmog game needs). Name some lexica to mirror fewer. Re-run it now and then (only changed files are uploaded). A file the index
lists but R2 lacks is fetched from Woogles on first use and kept.

## 4. The app

```sh
version=$(sh scripts/prepare-version.sh v1.0.4 | tail -1)   # the tag in upstream.lock, or newer
WRANGLER="npx --prefix $PWD/worker wrangler" BUCKET=macondo-web sh scripts/upload-version.sh build/$version
echo "$version" > /tmp/current && wr r2 object put macondo-web/current --file /tmp/current --remote
```

`prepare-version.sh` uses upstream's released bundle (checked against the release's SHA-256) when `patches/` is
empty, else builds upstream's source at that tag with `patches/` applied (needs Zig and Go; a few minutes). Each
version lives in R2 under `v/<version>/` forever; `current` says which one `/` serves.

## 5. Deploy

```sh
wr deploy --config ../my-macondo/wrangler.jsonc
```

Open your domain: **New game**, **Generate moves**, **Simulate**. Check the isolation in the browser console:
`crossOriginIsolated` must be `true`.

## 6. The AI explainer (optional)

Visitors can always bring their own key (Explanation settings). For a default model the site pays for, any
OpenAI-compatible provider works (this site uses Neuralwatt):

```sh
wr secret put NEURALWATT_API_KEY --config ../my-macondo/wrangler.jsonc     # paste the key; never commit it
```

and set `EXPLAIN_MODELS` (allowed models, the first is the default) and the daily limits in `vars`; see
`worker/wrangler.jsonc`. Without the secret the site's own provider is simply off.

## 7. Keeping up with upstream

Upgrading is steps 4's three commands with the new tag; rolling back is writing the old version to `current`. No
redeploy either way (the Worker re-reads `current` within 30 s). To automate it as the reference site does (hourly, end-to-end tested before serving, nightly staging of
upstream's master at `/next`), use [examples/github-actions](../examples/github-actions/).

## Test it

```sh
cd test && npm ci && npx playwright install --with-deps chromium webkit
BASE=https://macondo.example.com npx playwright test            # Chrome and Safari (WebKit), computer and phone
# CI runs only Chrome's (--project=desktop --project=phone), to keep its minutes down
```

## Troubleshooting

| Symptom | Cause |
|---|---|
| "This page can't run the engine: it needs SharedArrayBuffer" | The page isn't cross-origin isolated: something stripped COOP/COEP (another Worker or Transform Rule on the route?), or the page was opened in an iframe |
| A CSP error about `static.cloudflareinsights.com` | Web Analytics' auto-injection on the zone; harmless (the page is `no-transform`), turn it off for the host to quiet it |
| Woogles games don't load | `/api/` is rate-limited (429) or Woogles is down; check `wr tail` |
| Lexicon "not found" | Run `sync-lexica.sh`; check `lexica/index.json` in R2 |
| `gui.wasm` fails to load | Uploaded with the wrong content type: re-run `upload-version.sh` (it sets `application/wasm`) |
