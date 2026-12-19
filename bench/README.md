# patchpack benchmark

Self-contained benchmark for patchpack against similar serializers. Uses its own dependencies (pnpm) and runs its TypeScript harness with tsx. The current patchpack is measured as it ships: every run first builds the package (`../scripts/build.mjs`) and imports `../dist/index.mjs`, like the competitors, which run from their built packages.

See the [JavaScript codec comparison](codec.md) for encode and decode timings with patch application excluded.

The [incremental registration PoC](incremental.md) compares structural changes with fixed and mutable layouts. Run `npm --prefix bench run bench:incremental` from the repository root.

The [initial schema registration analysis](registration/README.md) compares declaration reuse, lazy and eager slots, and numeric dispatch on all four Mosx game traces.

## Setup

```sh
pnpm install          # in the repository root first: the build of the current patchpack needs its dev dependencies
cd bench
pnpm install          # includes the baseline, patchpack@0.4.2 from npm (alias `patchpack-042`)
pnpm setup:wip        # optional: extracts git ref refs/baseline/wip into bench/.baseline for the `wip` variant
```

## Run

| command | what it does |
|---|---|
| `pnpm bench` | Full run: every case × implementation, patchpack `baseline` (0.4.2), `current` and `browser` (the script bundle, state and stream cells), 3 fresh-process rounds. Rewrites `RESULTS.md` (about 20 min on an M5 Pro). |
| `pnpm bench:ab` | Patchpack `baseline` (0.4.2) vs `current` (plus the colyseus cells for the headline), 3 rounds with shorter sampling; prints the patchpack-vs-colyseus table, then the speedup per case and the geometric mean; saves `results/ab-latest.md` (about 11 min). |
| `pnpm bench:colyseus` | Only patchpack (baseline and current) vs @colyseus/schema: full state, delta stream, delta latency vs state size; time ratios for both patchpack variants and bytes; saves `results/colyseus-latest.md`. |
| `pnpm bench:sizes` | Size report only (no timing): raw / gzip / brotli bytes per case. Rewrites the tracked `results/sizes-<variant>.md` (`sizes-current.md` by default). `PATCHPACK=baseline pnpm bench:sizes` for 0.4.2, `PATCHPACK=browser` for the script bundle (both `current` and `browser` build the package first). |
| `pnpm run profile <caseId> [impl] [baseline\|current\|browser\|wip]` | CPU profile of one cell into `profiles/*.cpuprofile`. |
| `pnpm typecheck` | Type-checks the harness (`src/`); it needs no build. |

Options for `bench` and `bench:ab` (after `--`):

- `--filter <regex>`: case ids to run, e.g. `--filter 'state/large|stream/primitive/'`
- `--impls a,b`: implementations, e.g. `--impls patchpack,msgpackr-rec`
- `--pp baseline,current`: patchpack variants (default `baseline,current,browser` for `bench`, `baseline,current` for `bench:ab` and `bench:colyseus`; add `wip` to run it too, e.g. `--pp baseline,wip,current`)
- `--rounds N` (default 3), `--quick` (shorter sampling)
- `--render <results/x.json>`: re-render a saved run without timing (with `--colyseus` for only that table)
- `--time-failing`: time cells that fail parity anyway (marked `FAIL (time)`); on by default in `bench:ab`

Filtered runs (`--filter`, `--impls` or `--pp`) write `results/partial-latest.md`, `results/ab-partial.md` or `results/colyseus-partial.md` (not tracked) and leave `RESULTS.md`, `results/ab-latest.md` and `results/colyseus-latest.md` alone; their JSON records the filter, so `--render` of it writes the partial files too. Raw numbers of every run go to `results/*.json` (local only: not tracked in git).

A single cell: `PATCHPACK=current NODE_PATH=./node_modules node --import tsx src/worker.ts stream/primitive/encode patchpack`.

## Implementations

`patchpack` (schema types as classes), `patchpack-untyped` (`new PatchPack()`, every object is a map), `json` (`JSON.stringify` / `JSON.parse`), `notepack` (notepack.io), `msgpack` (@msgpack/msgpack), `msgpackr` (plain), `msgpackr-rec` (msgpackr records with structures shared between encoder and decoder, the schema-like mode), `cborx` (cbor-x), `colyseus` (@colyseus/schema with `@type` decorators: full state and per-change deltas), `avsc` (Avro, full state only).

Patchpack variants (`--pp`, or `PATCHPACK=` for a single worker):

- `baseline`: the published patchpack@0.4.2, installed from npm under the alias `patchpack-042` (CommonJS, with its own notepack.io 2.x dependency).
- `current`: the build of the working tree made when the run starts (`../dist/index.mjs`). `pnpm bench:sizes` and `pnpm run profile` build it too; a single worker run by hand needs `node ../scripts/build.mjs` first.
- `browser`: the script bundle of the same build (`../browser/patchpack.min.js`, ES2020, minified; `pnpm bench:sizes` and `pnpm run profile` build it too), run as a classic script in the worker's realm as a `<script>` tag runs it; only the `patchpack` and `patchpack-untyped` cells of the `state/*` and `stream/*` cases (untyped: every object is a map, which creates the most class instances). It shows what the bundle's lowered syntax costs against the npm build.
- `wip` (optional, only when listed in `--pp`): git ref `refs/baseline/wip` extracted into `bench/.baseline` by `pnpm setup:wip` (another ref: `WIP_REF=<ref> pnpm setup:wip`), run from source with tsx.

## Cases

- `state/<tiny|small|large|deep>/<encode|decode>`: full state snapshot. tiny = 10 users / 100 messages, small = 50 / 1 000, large = 100 / 10 000, deep = a 9-level org tree.
- `stream/<mixed|mixed+old|primitive|primitive+old>/<encode|decode>`: 1 000 JSON patches on a 50 users / 1 000 messages state; `+old` adds `oldValue` to replace/remove.
- `scale/<op>/<n>/<encode|decode>`: 50 patches of one kind on a state of n users and n messages (n = 100, 1 000, 10 000) to show how a patch's cost grows with the state.
- `schema/<types-classes|types-arrays|build-small|build-large>`: `new PatchPack(types)` and the first `encodeState` that builds the schema.

## Method

- One process per cell (case × implementation × variant), rounds interleaved with the order reversed every other round; cells never share JIT state.
- Parity gate before timing: decoded output must deep-equal the input (both sides JSON-normalised). For patch streams every decoded patch is compared and probe patches touching nodes after the stream are decoded too. Failing cells are reported as FAIL and not timed (except with `--time-failing`).
- Timing with tinybench (`hrtime`), per-process median, then the median across rounds; `±` is half the range across rounds. Cells with expensive per-iteration setup use `beforeEach` (not timed) and a fixed iteration count.

## Layout

```
src/model.ts      fixtures: chat and org states, patch streams, scaling batches (deterministic, no RNG)
src/registry.ts   case ids and which implementations run them
src/cases.ts      per-cell setup, parity gate, function to time, sizes
src/colyseus.ts   @colyseus/schema models (decorators) and patch-to-mutation mapping
src/avro.ts       avsc schemas
src/patchpack.ts  loads baseline, current or wip by PATCHPACK env
src/worker.ts     runs one cell (tinybench), prints a RESULT line
src/run.ts        orchestrator (fresh process per cell, rounds, aggregation)
src/report.ts     markdown tables
src/sizes.ts      size-only report
```

`NODE_PATH` is set to `bench/node_modules` for the workers so that the `wip` variant's runtime dependency (`debug`, imported by the code in `.baseline`) resolves. 0.4.2 resolves notepack.io through its own package; the current code has no runtime dependencies.
