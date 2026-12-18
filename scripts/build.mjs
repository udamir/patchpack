// Clean build: declarations (tsc), the npm entry as CommonJS and ESM bundles (esbuild), the browser bundles.
// Cross-platform: no shell commands.
import { rmSync, writeFileSync, readFileSync, readdirSync, rmdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { buildSync } from "esbuild"
import { buildBrowser } from "./build-browser.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))
const require = createRequire(import.meta.url)
const compilerManifest = require.resolve("typescript/package.json")
const compiler = resolve(dirname(compilerManifest), require(compilerManifest).bin.tsc)

rmSync(root + "dist", { recursive: true, force: true })
execFileSync(process.execPath, [compiler, "-p", root + "tsconfig.build.json"], { stdio: "inherit" })

// keep only the declarations reachable from the entry (the internal modules are bundled, not part of the API):
// `from "./x"` (import / export) and `import("./x")` (inline type imports)
const reachable = new Set()
const visit = (file) => {
  if (reachable.has(file)) { return }
  reachable.add(file)
  for (const [, spec] of readFileSync(file, "utf8").matchAll(/(?:from |import\()"(\.[^"]+)"/g)) { visit(resolve(dirname(file), spec + ".d.ts")) }
}
visit(root + "dist/index.d.ts")
const prune = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      prune(path)
      if (readdirSync(path).length === 0) { rmdirSync(path) }
    } else if (!reachable.has(path)) {
      rmSync(path)
    }
  }
}
prune(root + "dist")

const npm = {
  entryPoints: [root + "src/index.ts"],
  bundle: true,
  target: "es2020",
  platform: "neutral",
  legalComments: "none",
}
buildSync({ ...npm, format: "cjs", outfile: root + "dist/index.js" })
buildSync({ ...npm, format: "esm", outfile: root + "dist/index.mjs" })
// types of the ESM entry: the same declarations
writeFileSync(root + "dist/index.d.mts", 'export * from "./index.js"\n')

buildBrowser()
