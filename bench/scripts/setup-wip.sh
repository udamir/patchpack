#!/usr/bin/env bash
# Optional: extract a git ref of patchpack (default refs/baseline/wip) into bench/.baseline for the `wip` variant
# (`--pp baseline,wip,current`). The default baseline is patchpack@0.4.2 from npm and needs no setup.
set -euo pipefail
BENCH_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_DIR="$(cd "$BENCH_DIR/.." && pwd)"
REF="${WIP_REF:-${BASELINE_REF:-refs/baseline/wip}}"
rm -rf "$BENCH_DIR/.baseline"
mkdir -p "$BENCH_DIR/.baseline"
paths=(src)
if git -C "$REPO_DIR" cat-file -e "$REF:index.ts" 2>/dev/null; then
  paths+=(index.ts)
fi
git -C "$REPO_DIR" archive "$REF" "${paths[@]}" | tar -x -C "$BENCH_DIR/.baseline"
# the source uses require(); keep it CommonJS although bench/ is "type": "module"
echo '{ "type": "commonjs" }' > "$BENCH_DIR/.baseline/package.json"
git -C "$REPO_DIR" rev-parse --short "$REF" > "$BENCH_DIR/.baseline/REF"
echo "wip: $(cat "$BENCH_DIR/.baseline/REF") -> $BENCH_DIR/.baseline"
