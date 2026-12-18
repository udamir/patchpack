// Loads one patchpack implementation per process, chosen by PATCHPACK=baseline|current|browser|wip.
// baseline = patchpack@0.4.2 from npm (dependency alias `patchpack-042`, CommonJS)
// current  = the repo's built package ../dist/index.mjs (run.ts builds it first; `node ../scripts/build.mjs` by hand)
// browser  = the repo's script bundle ../browser/patchpack.min.js (ES2020 IIFE, built with dist), run as a classic
//            script in this realm, as a <script> tag runs it
// wip      = optional: bench/.baseline (git ref refs/baseline/wip, extracted by `pnpm setup:wip`), run from source with tsx
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import { runInThisContext } from "node:vm"
// the current API: the harness's calls are type-checked against it (0.4.2 and the bundle have the same methods)
import type { PatchPack as CurrentPatchPack } from "../../src/index.ts"

export type PPVariant = "baseline" | "current" | "browser" | "wip"

export const ppVariant = (process.env.PATCHPACK || "current") as PPVariant

const wipIndex = ["../.baseline/src/index.ts", "../.baseline/index.ts"]
  .map(path => fileURLToPath(new URL(path, import.meta.url)))
  .find(path => existsSync(path))

const currentIndex = fileURLToPath(new URL("../../dist/index.mjs", import.meta.url))
const browserBundle = fileURLToPath(new URL("../../browser/patchpack.min.js", import.meta.url))

if (ppVariant === "current" && !existsSync(currentIndex)) {
  throw new Error("../dist is missing: run `node ../scripts/build.mjs` (pnpm build in the repo root) first")
}
if (ppVariant === "browser" && !existsSync(browserBundle)) {
  throw new Error("../browser is missing: run `node ../scripts/build.mjs` (pnpm build in the repo root) first")
}
if (ppVariant === "wip" && !wipIndex) {
  throw new Error("bench/.baseline is missing: run `pnpm setup:wip` first (only needed for the optional `wip` variant)")
}

const mod: any = ppVariant === "baseline"
  ? await import("patchpack-042")
  : ppVariant === "current"
    // by URL: the build is loaded as it ships, and `pnpm typecheck` does not need it built
    ? await import(pathToFileURL(currentIndex).href)
    : ppVariant === "browser"
      // the bundle declares `var patchpack`: a global of this realm, as in a browser
      ? runInThisContext(readFileSync(browserBundle, "utf8") + "\n;patchpack", { filename: browserBundle })
      : ppVariant === "wip" && wipIndex
        // by URL: the optional extracted tree is not type-checked with the bench
        ? await import(pathToFileURL(wipIndex).href)
        : (() => { throw new Error(`PATCHPACK must be baseline, current, browser or wip, got ${ppVariant}`) })()

export const PatchPack: typeof CurrentPatchPack = mod.PatchPack ?? mod.default?.PatchPack
