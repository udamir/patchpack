# Contributing

The development toolchain uses TypeScript 7 and Vite+. Use Node.js 22.18–22.x, 24.11–24.x, or 26 and later.

```sh
pnpm install
pnpm typecheck        # sources (with checked indexed access against the ES2020 library), tests, and the public types (tests/types.test-d.ts)
pnpm test             # pnpm test:coverage: the same with the 100% coverage gate
pnpm build            # dist/ and browser/ (not tracked: pnpm pack builds them)
```

The CI also type-checks a consumer of the packed package (`tests/consumer`) with TypeScript 5.7, the oldest the declarations support, and TypeScript 7; it asserts the names of every value export and the exact public shape of each, static members included, and of every exported type (a declaration widened to `any`, made writable, added or removed fails it; type-only exports cannot be enumerated, so an added one is not caught) and that the classes stay nominal (a subclass cannot redeclare a private member). It type-checks the benchmark harness too.

## Documentation

Run `pnpm docs:dev` for the VitePress portal and YAML playground. Use `pnpm docs:build` to generate the static site in `docs/.vitepress/dist` and `pnpm docs:preview` to serve that build locally.

## Random tests

The property and fuzz tests are seeded. Environment variables (also listed in `tests/helpers.ts`):

| variable | default | |
|---|---|---|
| `SEED` | random | Seed of every fast-check run and of the encoders' starting epochs in the seeded tests. A failure prints it (`seed: N`); `SEED=N pnpm exec vp test run <file> -t "<test>"` replays it exactly. |
| `PROP_RUNS` | 2 000 | Runs of `tests/patchpack.property.test.ts`. |
| `FUZZ_RUNS` | 50 000 | Runs of `tests/fuzz.test.ts`. |

A test may take 30 s (`testTimeout`); a longer run needs `--testTimeout=0` (`PROP_RUNS=20000 pnpm exec vp test run tests/patchpack.property.test.ts --testTimeout=0`).

## Benchmark

`bench/` is a separate pnpm package that measures the built package against 0.4.2 and other serializers: see [bench/README.md](bench/README.md); `cd bench && pnpm typecheck` checks its sources (strict). A change that affects performance refreshes `bench/RESULTS.md` (`cd bench && pnpm bench`).
