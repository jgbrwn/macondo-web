#!/bin/sh
# Downloads upstream Macondo's analysis-board bundle for a release and checks
# it: against the SHA-256 pinned in upstream.lock (default), or, with
# --new, against the .sha256 the release carries (and prints it, for a bump).
#
#   scripts/fetch-upstream.sh [--new] [tag] [out-dir]     -> out-dir/<tag>/
set -eu
cd "$(dirname "$0")/.."
new=
[ "${1:-}" = --new ] && { new=1; shift; }
tag=${1:-$(sed -n 's/^tag=//p' upstream.lock)}
out=${2:-build}
case "$tag" in v[0-9]*.[0-9]*.[0-9]*) ;; *) echo "bad tag: $tag" >&2; exit 1 ;; esac
repo=${UPSTREAM_REPO:-domino14/macondo}
name="analysis-board-$tag.tar.gz"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 -o "$tmp/$name" "https://github.com/$repo/releases/download/$tag/$name"
curl -fsSL --retry 3 -o "$tmp/$name.sha256" "https://github.com/$repo/releases/download/$tag/$name.sha256"
got=$(sha256sum "$tmp/$name" | cut -d' ' -f1)
published=$(cut -d' ' -f1 "$tmp/$name.sha256")
[ "$got" = "$published" ] || { echo "$name: SHA-256 differs from the release's .sha256" >&2; exit 1; }
if [ -z "$new" ]; then
  pinned=$(sed -n 's/^sha256=//p' upstream.lock)
  [ "$(sed -n 's/^tag=//p' upstream.lock)" = "$tag" ] || { echo "$tag isn't the pinned tag (use --new)" >&2; exit 1; }
  [ "$got" = "$pinned" ] || { echo "$name: SHA-256 differs from upstream.lock" >&2; exit 1; }
fi
dest="$out/$tag"
rm -rf "$dest"; mkdir -p "$dest"
# The bundle is files at the top: refuse absolute paths and ..
if tar -tzf "$tmp/$name" | grep -qE '(^/|(^|/)\.\.(/|$))'; then echo "unsafe paths in $name" >&2; exit 1; fi
tar -xzf "$tmp/$name" -C "$dest" --no-same-owner --no-same-permissions
[ -f "$dest/web.html" ] && [ -f "$dest/gui.wasm" ] && [ -f "$dest/macondo-zig.wasm" ] || { echo "$name: not an analysis board" >&2; exit 1; }
echo "$tag $got -> $dest"
