// Size report (no timing): encoded bytes, gzip and brotli per state / patch-stream case and implementation.
// Usage: PATCHPACK=baseline|current|browser|wip node --import tsx src/sizes.ts   (pnpm bench:sizes, which builds
// current and browser first); writes results/sizes-<variant>.md
import { writeFileSync, mkdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join, dirname } from "node:path"
import { CASES } from "./registry.ts"
import { buildCell } from "./cases.ts"
import { ppVariant } from "./patchpack.ts"

const cases = CASES.filter((c) => (c.group === "state" || c.group === "stream") && c.id.endsWith("/encode"))
const impls = [...new Set(cases.flatMap((c) => c.impls))]
const num = (n: number) => n.toLocaleString("en-US")

const variantLabel = ppVariant === "baseline" ? "baseline: patchpack@0.4.2 from npm" : ppVariant === "wip" ? "wip: bench/.baseline" : ppVariant === "browser" ? "browser: ../browser/patchpack.min.js" : "current: ../dist build"
const L: string[] = [`# Encoded sizes (patchpack ${variantLabel})`, "",
  "Bytes as `raw / gzip / brotli`. Patch streams: 1 000 patches, all messages summed (compressed: concatenated). FAIL = the round trip did not reproduce the input (size shown in brackets).", ""]
L.push(`| implementation | ${cases.map((c) => c.id.replace("/encode", "")).join(" | ")} |`, `|---|${cases.map(() => "---:").join("|")}|`)
for (const impl of impls) {
  const cells = cases.map((c) => {
    if (!c.impls.includes(impl)) return "n/a"
    const cell = buildCell(c.id, impl)
    if ("skip" in cell) return "n/a"
    const s = cell.sizes
    if (!s) return cell.parity.ok ? "–" : "FAIL"
    const txt = `${num(s.raw)} / ${num(s.gzip)} / ${num(s.brotli)}`
    return cell.parity.ok ? txt : `FAIL (${txt})`
  })
  L.push(`| ${impl} | ${cells.join(" | ")} |`)
  process.stderr.write(".")
}
process.stderr.write("\n")
const md = L.join("\n")
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "results")
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, `sizes-${ppVariant}.md`), md + "\n")
console.log(md)
