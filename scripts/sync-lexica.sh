#!/bin/sh
# Mirrors Woogles' lexica (the files the desktop app downloads, from
# woogles.io/wasm/2026/: word graphs, leaves, alpha DAWGs for WordSmog and
# compressed word maps where Woogles has them) into R2: lexica/<file>, and lexica/index.json with
# each file's size, which the site lists to the page. Only changed files
# (by size and SHA-256 kept in the index) are uploaded.
#
#   WRANGLER="scripts/wr.sh" BUCKET=macondo-web scripts/sync-lexica.sh [NWL23 CSW24 ...]
set -eu
bucket=${BUCKET:-macondo-web}
wr=${WRANGLER:-npx wrangler}
src=${LEXICA_SOURCE:-https://woogles.io/wasm/2026}
lexica=${*:-NWL23 CSW24 NWL20 CSW21 ECWL FRA24 RD29 NSF25 DISC2 FILE2017 OSPS50}
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
$wr r2 object get "$bucket/lexica/index.json" --file "$tmp/old.json" --remote >/dev/null 2>&1 || echo '{"files":{},"sha256":{}}' > "$tmp/old.json"
: > "$tmp/list"
for l in $lexica; do
  case "$l" in *[!A-Z0-9]*) echo "bad lexicon name $l" >&2; exit 1 ;; esac
  for e in kwg klv2 kad wmp.zst; do
    f="$l.$e"
    # An alpha DAWG or a word map is optional; Woogles answers a file it
    # hasn't with its page (and a 200).
    optional=; case "$e" in kad|wmp.zst) optional=1 ;; esac
    curl -fsSL --retry 3 -o "$tmp/$f" "$src/$f" || { [ -n "$optional" ] && continue; exit 1; }
    magic=$(head -c 4 "$tmp/$f" | od -An -tx1 | tr -d ' \n')
    case "$e:$magic" in
      wmp.zst:28b52ffd) ;;
      wmp.zst:*|*:3c*|*:) [ -n "$optional" ] && continue; echo "$f isn't a lexicon file" >&2; exit 1 ;;
    esac
    sum=$(sha256sum "$tmp/$f" | cut -d' ' -f1)
    size=$(wc -c < "$tmp/$f")
    old=$(python3 -c "import json,sys; print(json.load(open('$tmp/old.json')).get('sha256',{}).get('$f',''))")
    if [ "$old" != "$sum" ]; then
      echo "upload $f ($size bytes)"
      $wr r2 object put "$bucket/lexica/$f" --file "$tmp/$f" --content-type application/octet-stream --remote >/dev/null
    fi
    echo "$f $size $sum" >> "$tmp/list"
  done
done
python3 - "$tmp/list" "$tmp/index.json" <<'PY'
import json, sys
files, sums = {}, {}
for line in open(sys.argv[1]):
    f, size, s = line.split()
    files[f] = int(size); sums[f] = s
json.dump({"files": files, "sha256": sums}, open(sys.argv[2], "w"), sort_keys=True)
PY
$wr r2 object put "$bucket/lexica/index.json" --file "$tmp/index.json" --content-type application/json --remote >/dev/null
echo "index: $(wc -l < "$tmp/list") files"
