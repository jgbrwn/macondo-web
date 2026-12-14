#!/bin/sh
# Uploads a fetched version (scripts/fetch-upstream.sh) to R2 under v/<tag>/.
# Versions never change: files already there are left alone.
#
#   WRANGLER="scripts/wr.sh" BUCKET=macondo-web scripts/upload-version.sh build/v1.0.4
set -eu
dir=${1:?usage: upload-version.sh <build/tag>}
tag=$(basename "$dir")
echo "$tag" | grep -qE '^v[0-9]+\.[0-9]+\.[0-9]+' && [ -f "$dir/web.html" ] || { echo "not an app version: $dir" >&2; exit 1; }
bucket=${BUCKET:-macondo-web}
wr=${WRANGLER:-npx wrangler}
cd "$dir"
find . -type f ! -name 'site.json' | sed 's|^\./||' | sort | while IFS= read -r f; do
  case "$f" in *.wasm) ct=application/wasm ;; *.js) ct="text/javascript; charset=utf-8" ;; *.css) ct="text/css; charset=utf-8" ;;
    *.html) ct="text/html; charset=utf-8" ;; *.json) ct=application/json ;; *.woff2) ct=font/woff2 ;; *.woff) ct=font/woff ;; *) ct=application/octet-stream ;; esac
  echo "v/$tag/$f"
  $wr r2 object put "$bucket/v/$tag/$f" --file "$PWD/$f" --content-type "$ct" --remote >/dev/null || { echo "upload failed: $f" >&2; exit 1; }
done
