// Browser bundles for <script> tags: an IIFE exposing the global `patchpack` (plain and minified).
// The npm entry (dist/) has no dependencies and no Node APIs, so bundlers use it directly.
import { buildSync } from "esbuild"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const { version } = JSON.parse(readFileSync(root + "package.json", "utf8"))

export const options = (minify) => ({
  entryPoints: [root + "src/index.ts"],
  bundle: true,
  format: "iife",
  globalName: "patchpack",
  target: "es2020",
  platform: "neutral",
  minify,
  legalComments: "none",
  banner: { js: `/* patchpack@${version} | MIT */` },
})

export const buildBrowser = () => {
  buildSync({ ...options(false), outfile: root + "browser/patchpack.js" })
  buildSync({ ...options(true), outfile: root + "browser/patchpack.min.js" })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) { buildBrowser() }
