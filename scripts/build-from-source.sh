#!/bin/sh
# Builds the analysis board from upstream Macondo's source at a ref (a tag,
# a branch, a commit), with this repository's patches/*.patch applied in
# order, into build/<version>/ as fetch-upstream.sh would leave a release.
# Needs the pinned Zig (zigcore/build.zig.zon), Go (go.mod) and Node.
#
#   scripts/build-from-source.sh master        -> build/v1.0.4-12-gabcdef0/
#   scripts/build-from-source.sh v1.0.4 --no-patches
set -eu
ref=${1:-master}
patches=1; [ "${2:-}" = --no-patches ] && patches=
patchdir=${PATCHES_DIR:-}
here=$(cd "$(dirname "$0")/.." && pwd)
src=${MACONDO_SRC:-$here/build/src}
repo=${UPSTREAM_REPO:-domino14/macondo}
if [ -d "$src/.git" ]; then
  git -C "$src" fetch -q --tags origin && git -C "$src" checkout -q -f "$ref" && git -C "$src" reset -q --hard "origin/$ref" 2>/dev/null || git -C "$src" reset -q --hard "$ref"
  git -C "$src" clean -qfdx -e node_modules
else
  git clone -q "https://github.com/$repo" "$src" && git -C "$src" checkout -q "$ref"
fi
version=$(git -C "$src" describe --tags --always)
if [ -n "$patches" ]; then
  for p in "${patchdir:-$here/patches}"/*.patch; do
    [ -f "$p" ] || continue
    # A patch whose commit (format-patch's From line) upstream merged as is.
    sha=$(sed -n '1s/^From \([0-9a-f]\{40\}\) .*/\1/p' "$p")
    if [ -n "$sha" ] && git -C "$src" merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then
      echo "patch: $(basename "$p") is upstream already"; continue
    fi
    echo "patch: $(basename "$p")"
    git -C "$src" apply --3way "$p" || { echo "patches/$(basename "$p") no longer applies to $ref" >&2; exit 1; }
  done
  # The patches' hash in the version: a version's files never change in R2.
  if [ -n "$(ls "$here"/patches/*.patch 2>/dev/null)" ]; then
    version="$version+web.$(cat "$here"/patches/*.patch | sha256sum | cut -c1-8)"
  fi
fi
(cd "$src/gui/frontend" && npm ci --silent)
(cd "$src" && sh gui/web/build.sh)
stage=$(mktemp -d); trap 'rm -rf "$stage"' EXIT
# Releases before upstream's bundle.sh (v1.0.4 and older): our copy of it.
bundle=gui/web/bundle.sh; [ -f "$src/$bundle" ] || { cp "$here/scripts/upstream-bundle.sh" "$src/gui/web/bundle.sh"; }
(cd "$src" && sh "$bundle" "$version" "$stage" >/dev/null)
out="$here/build/$version"; rm -rf "$out"; mkdir -p "$out"
tar -xzf "$stage/analysis-board-$version.tar.gz" -C "$out"
echo "$version" > "$here/build/LAST_VERSION"
echo "$version -> $out"
