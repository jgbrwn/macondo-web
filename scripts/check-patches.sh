#!/bin/sh
# Checks that patches/ apply, in order, to upstream at each ref given
# (default: the pinned tag and master).
#   scripts/check-patches.sh [ref ...]
set -eu
cd "$(dirname "$0")/.."
[ -n "$(ls patches/*.patch 2>/dev/null)" ] || { echo "no patches"; exit 0; }
refs=${*:-"$(sed -n 's/^tag=//p' upstream.lock) master"}
src=$(mktemp -d); trap 'rm -rf "$src"' EXIT
# A full clone: a 3-way apply needs the files the patches were made from.
git clone -q https://github.com/${UPSTREAM_REPO:-domino14/macondo} "$src"
status=0
for ref in $refs; do
  git -C "$src" checkout -q -f "$ref" && git -C "$src" clean -qfdx
  for p in patches/*.patch; do
    # Upstream merged its commit as is (build-from-source.sh skips it too).
    sha=$(sed -n '1s/^From \([0-9a-f]\{40\}\) .*/\1/p' "$p")
    if [ -n "$sha" ] && git -C "$src" merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then echo "$ref: $(basename "$p") is upstream already"; continue; fi
    if ! git -C "$src" apply --3way "$PWD/$p" >/dev/null 2>&1; then echo "$ref: $(basename "$p") doesn't apply"; status=1; break; fi
  done
  [ $status = 0 ] && echo "$ref: all patches apply"
  git -C "$src" reset -q --hard
done
exit $status
