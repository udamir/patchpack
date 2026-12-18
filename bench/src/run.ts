// Orchestrator: runs every cell in a fresh process (worker.ts), interleaved over rounds, and aggregates.
//   node --import tsx src/run.ts                 full competitor run (patchpack baseline + current), writes RESULTS.md
//   node --import tsx src/run.ts --ab            baseline (0.4.2) vs current patchpack (+ colyseus headline), prints speedups
//   node --import tsx src/run.ts --colyseus      patchpack (baseline + current) vs @colyseus/schema only
// Patchpack variants (--pp): baseline = patchpack@0.4.2 from npm, current = ../dist build, browser = ../browser script
// bundle (state and stream cases only; in the full run by default), wip = optional bench/.baseline
// Options: --rounds N  --filter <regex on case id>  --impls a,b  --pp baseline,current[,wip]  --quick  --time-failing
//          --no-write (do not touch RESULTS.md)  --render <results/*.json> (re-render a saved run, no timing)
import { spawnSync } from "node:child_process"
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import os from "node:os"
import { CASES, PP_IMPLS, BROWSER_CELL } from "./registry.ts"
import { renderFull, renderAB, renderColyseus, type Agg, type RunMeta } from "./report.ts"

const benchDir = join(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const opt = (name: string, def?: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def }
const flag = (name: string) => args.includes(name)

const ab = flag("--ab")
const coly = flag("--colyseus")
const quick = flag("--quick") || ab || coly
const renderFrom = opt("--render")
const rounds = +(opt("--rounds", ab ? "3" : "3")!)
const filter = new RegExp(opt("--filter", ".*")!)
const implFilter = opt("--impls")?.split(",")
// the browser bundle is part of the full run; A/B and colyseus runs compare the release with the npm build
const ppList = (opt("--pp", ab || coly ? "baseline,current" : "baseline,current,browser")!).split(",")
const timeFailing = flag("--time-failing") || ab
const filterArgs = ["--filter", "--impls", "--pp"].filter((o) => opt(o) !== undefined).map((o) => `${o} ${opt(o)}`)
const partialRun = filterArgs.length > 0
// RESULTS.md is only rewritten by a complete run; partial runs write bench/results/partial-latest.md
const write = !flag("--no-write")

const unknownPP = ppList.filter((p) => !["baseline", "current", "browser", "wip"].includes(p))
if (unknownPP.length) { console.error(`--pp: unknown patchpack variant(s) ${unknownPP.join(", ")} (baseline, current, browser, wip)`); process.exit(1) }

// wip (optional, only when asked for) is the git ref refs/baseline/wip extracted into bench/.baseline
if (!renderFrom && ppList.includes("wip") && ![".baseline/src/index.ts", ".baseline/index.ts"].some(path => existsSync(join(benchDir, path)))) {
  console.error("bench/.baseline is missing: run `pnpm setup:wip` first (needed only for --pp ...,wip)")
  process.exit(1)
}

// current = the built package (../dist, what ships), rebuilt from the working tree before every run (with browser/)
if (!renderFrom && (ppList.includes("current") || ppList.includes("browser"))) {
  const b = spawnSync(process.execPath, [join(benchDir, "../scripts/build.mjs")], { cwd: join(benchDir, ".."), stdio: "inherit" })
  if (b.status !== 0) {
    console.error("building patchpack failed (on a fresh clone, run `pnpm install` in the repository root first: the build needs its dev dependencies)")
    process.exit(1)
  }
}

interface Job { caseId: string, impl: string, pp: string }
const jobs: Job[] = []
for (const c of CASES) {
  if (!filter.test(c.id)) continue
  for (const impl of c.impls) {
    // A/B and colyseus modes: patchpack cells plus colyseus cells (for the patchpack-vs-colyseus headline)
    if ((ab || coly) && !PP_IMPLS.includes(impl) && impl !== "colyseus") continue
    if (coly && !c.impls.includes("colyseus")) continue
    if (implFilter && !implFilter.includes(impl)) continue
    if (PP_IMPLS.includes(impl)) {
      for (const pp of ppList) if (pp !== "browser" || BROWSER_CELL(c.id, impl)) jobs.push({ caseId: c.id, impl, pp })
    }
    else jobs.push({ caseId: c.id, impl, pp: "-" })
  }
}

const key = (j: Job) => `${j.caseId}|${j.impl}|${j.pp}`
const results = new Map<string, any[]>()
const done = new Map<string, any>() // FAIL / SKIP / ERROR are deterministic: not re-run

const runJob = (j: Job) => {
  const wargs = ["--import", "tsx", "src/worker.ts", j.caseId, j.impl]
  if (quick) wargs.push("--quick")
  if (timeFailing) wargs.push("--time-failing")
  const env = { ...process.env, PATCHPACK: j.pp === "-" ? "current" : j.pp, NODE_PATH: join(benchDir, "node_modules") }
  const r = spawnSync(process.execPath, wargs, { cwd: benchDir, env, encoding: "utf8", maxBuffer: 64 << 20 })
  const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "))
  if (!line) return { status: "ERROR", reason: `worker exited ${r.status}: ${(r.stderr || "").split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 300)}` }
  return JSON.parse(line.slice(7))
}

const runAll = (): { meta: RunMeta, aggs: Agg[] } => {
const t0 = Date.now()
console.error(`${jobs.length} cells × ${rounds} rounds, fresh process each${ab ? " (A/B: baseline 0.4.2 vs current)" : ""}`)
for (let round = 0; round < rounds; round++) {
  // interleave: forward order on even rounds, reversed on odd rounds (baseline/current alternate who goes first)
  const order = round % 2 === 0 ? jobs : [...jobs].reverse()
  let n = 0
  for (const j of order) {
    n++
    const k = key(j)
    if (done.has(k)) continue
    const r = runJob(j)
    if (r.status === "OK" || r.status === "FAIL-TIMED") {
      if (!results.has(k)) results.set(k, [])
      results.get(k)!.push(r)
    } else {
      done.set(k, r)
    }
    const shown = r.p50 !== undefined ? `${(r.p50 / 1000).toFixed(2)} µs/${r.unit}` : r.status
    process.stderr.write(`\r[round ${round + 1}/${rounds} ${n}/${order.length} ${((Date.now() - t0) / 1000).toFixed(0)}s] ${j.caseId} ${j.impl} ${j.pp}: ${shown}`.padEnd(120).slice(0, 120))
  }
}
process.stderr.write("\n")

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

const aggs: Agg[] = jobs.map((j) => {
  const k = key(j)
  if (done.has(k)) { const r = done.get(k); return { ...j, status: r.status, reason: r.reason, sizes: r.sizes } }
  const rs = results.get(k)!
  const p50s = rs.map((r) => r.p50)
  return {
    ...j, status: rs[0].status, reason: rs[0].reason, unit: rs[0].unit, units: rs[0].units, sizes: rs[0].sizes,
    ns: median(p50s), nsMin: Math.min(...p50s), nsMax: Math.max(...p50s), rounds: p50s,
    rme: median(rs.map((r) => r.rme)), samples: median(rs.map((r) => r.samples)),
  }
})

const meta: RunMeta = {
  date: new Date().toISOString(),
  node: process.version, v8: process.versions.v8,
  os: `${os.type()} ${os.release()} ${os.arch()}`,
  cpu: `${os.cpus()[0]?.model ?? "?"} × ${os.cpus().length}`,
  memGB: Math.round(os.totalmem() / 2 ** 30),
  rounds, quick, ab, minutes: (Date.now() - t0) / 60000,
  ...(partialRun ? { partial: true, filter: filterArgs.join(" ") } : {}),
  baseline: `patchpack ${JSON.parse(readFileSync(join(benchDir, "node_modules/patchpack-042/package.json"), "utf8")).version} (npm)`,
  // wip: the commit setup-wip.sh extracted (bench/.baseline/REF), else what refs/baseline/wip points to now
  ...(ppList.includes("wip") ? { wipRef: (() => {
    try { return readFileSync(join(benchDir, ".baseline/REF"), "utf8").trim() } catch {}
    try { return spawnSync("git", ["rev-parse", "--short", "refs/baseline/wip"], { cwd: benchDir, encoding: "utf8" }).stdout.trim() || "?" } catch { return "?" }
  })() } : {}),
}

mkdirSync(join(benchDir, "results"), { recursive: true })
const stamp = meta.date.replace(/[:.]/g, "-")
writeFileSync(join(benchDir, "results", `${ab ? "ab" : coly ? "colyseus" : "full"}-${stamp}.json`), JSON.stringify({ meta, aggs }, null, 1))
return { meta, aggs }
}

const { meta, aggs } = renderFrom ? JSON.parse(readFileSync(renderFrom, "utf8")) as { meta: RunMeta, aggs: Agg[] } : runAll()
// a filtered run, now or when it was saved (--render of its JSON)
const partial = partialRun || meta.partial === true

// a partial (filtered) A/B or colyseus run writes *-partial.md and leaves the tracked *-latest.md alone
if (coly) {
  const md = renderColyseus(aggs, meta, true)
  console.log(md)
  if (write) writeFileSync(join(benchDir, "results", partial ? "colyseus-partial.md" : "colyseus-latest.md"), md + "\n")
} else if (ab) {
  const md = renderColyseus(aggs, meta, false) + "\n\n" + renderAB(aggs, meta)
  console.log(md)
  if (write) writeFileSync(join(benchDir, "results", partial ? "ab-partial.md" : "ab-latest.md"), md + "\n")
} else {
  const md = renderFull(aggs, meta)
  const target = join(benchDir, partial ? "results/partial-latest.md" : "RESULTS.md")
  const MARK = "<!-- manual notes below this line are kept when RESULTS.md is regenerated -->"
  const kept = existsSync(target) && readFileSync(target, "utf8").includes(MARK) ? readFileSync(target, "utf8").split(MARK)[1] : "\n"
  if (write) writeFileSync(target, md + "\n" + MARK + kept)
  console.log(md)
}
