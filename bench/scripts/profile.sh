#!/usr/bin/env bash
# CPU-profile one cell: scripts/profile.sh <caseId> [impl=patchpack] [baseline|current|browser|wip]
# baseline = patchpack@0.4.2 from npm; current = ../dist, browser = ../browser/patchpack.min.js (both built here); wip = bench/.baseline (`pnpm setup:wip`)
# Writes bench/profiles/<case>-<impl>-<variant>.cpuprofile (open in Chrome DevTools > Performance, or VS Code).
set -euo pipefail
BENCH_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CASE="${1:?caseId, e.g. stream/primitive/encode}"; IMPL="${2:-patchpack}"; VARIANT="${3:-current}"
NAME="$(echo "$CASE-$IMPL-$VARIANT" | tr '/+' '__')"
mkdir -p "$BENCH_DIR/profiles"
cd "$BENCH_DIR"
if [ "$VARIANT" = "current" ] || [ "$VARIANT" = "browser" ]; then node ../scripts/build.mjs; fi
PATCHPACK="$VARIANT" NODE_PATH="$BENCH_DIR/node_modules" node --cpu-prof --cpu-prof-dir=profiles --cpu-prof-name="$NAME.cpuprofile" \
  --import tsx src/worker.ts "$CASE" "$IMPL" --time-failing
echo "profile: $BENCH_DIR/profiles/$NAME.cpuprofile"
