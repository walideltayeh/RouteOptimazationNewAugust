#!/bin/bash
# The whole benchmark for the code as it stands:   bench/run.sh <tag> [markets...]
#   1. bundles the server into dist/bench/<tag> (a snapshot later runs can be compared with)
#   2. plans every market with it, three at a time, each on its own server and data folder
#   3. measures every plan against the yardsticks
# Then:  python bench/table.py <tag> [<earlier tag>]
set -e
TAG=$1; shift || true
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(dirname "$HERE")"; B="$REPO/dist/bench/${BUILD:-$TAG}"
PY="${PYTHON:-python3}"
if [ -z "$BUILD" ]; then
  mkdir -p "$B"; cd "$REPO"
  npx esbuild server/index.ts --platform=node --packages=external --bundle --format=esm --outdir="$B" --log-level=warning
  [ -d dist/public ] || npx vite build > /dev/null 2>&1
  ln -sfn "$REPO/dist/public" "$B/public"
fi
MARKETS=${@:-$("$PY" -c "import json; print(' '.join(m['name'] for m in json.load(open('$HERE/data/markets.json'))))")}
i=0
for m in $MARKETS; do i=$((i+1)); echo "$m $((5100 + i))"; done | xargs -P "${JOBS:-3}" -L 1 sh -c "\"$PY\" \"$HERE/bench.py\" \"$B\" $TAG \$0 \$1"
for m in $MARKETS; do echo "$m"; done | xargs -P 4 -I{} sh -c "\"$PY\" \"$HERE/metrics.py\" $TAG {} > \"$HERE/run/$TAG/{}/metrics.log\" 2>&1"
"$PY" "$HERE/table.py" $TAG
