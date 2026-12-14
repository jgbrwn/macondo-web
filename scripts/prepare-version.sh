#!/bin/sh
# Prepares the app for an upstream ref into build/<version>/ and prints the
# version on its last line: the release's own bundle (checked) when there are
# no patches and the ref is a release tag, else built from source with
# patches/ applied (version <describe>+web.<patches' hash>).
#
#   scripts/prepare-version.sh v1.0.5      scripts/prepare-version.sh master
set -eu
cd "$(dirname "$0")/.."
ref=${1:?usage: prepare-version.sh <tag|branch>}
if [ -z "$(ls patches/*.patch 2>/dev/null)" ] && echo "$ref" | grep -qE '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
  sh scripts/fetch-upstream.sh --new "$ref" >&2
  echo "$ref"
else
  rm -f build/LAST_VERSION
  sh scripts/build-from-source.sh "$ref" >&2
  cat build/LAST_VERSION
fi
