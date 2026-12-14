# Workflows for a deployment repository

These are the workflows the reference site runs, from a **private repository** that holds only its install:
this repository as a git submodule (`macondo-web/`), its `wrangler.jsonc` (whose `main`/`assets` point into
`macondo-web/worker/`), and these files in `.github/workflows/`.

| Workflow | Does |
|---|---|
| `upstream-deploy.yml` | Hourly: a new upstream release (or new patches) is prepared, uploaded, end-to-end tested on the live site at `/v/<version>/web.html`, then served. Nightly: upstream's master to `/next` (staging). Opens an issue on failure |
| `deploy.yml` | Deploys the Worker when the pinned code or config changes, then smoke-tests |
| `lexica.yml` | Weekly lexica mirror |

Set in the repository: secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`; variable `SITE`
(`https://your.domain`). The bucket is named `macondo-web` in them; change it if yours isn't.
