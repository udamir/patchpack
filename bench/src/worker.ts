// Runs ONE cell (case × implementation) in this process: parity gate, then tinybench.
// Usage: PATCHPACK=baseline|current|wip node --import tsx src/worker.ts <caseId> <impl> [--time-failing] [--quick]
// Prints one JSON line prefixed with "RESULT ".
import { Bench } from "tinybench"
import { buildCell } from "./cases.ts"
import { ppVariant } from "./patchpack.ts"

const [caseId, impl, ...flags] = process.argv.slice(2)
const timeFailing = flags.includes("--time-failing")
const quick = flags.includes("--quick")

const out = (r: object) => process.stdout.write("RESULT " + JSON.stringify({ caseId, impl, pp: ppVariant, ...r }) + "\n")

let cell
try {
  cell = buildCell(caseId, impl)
} catch (e: any) {
  out({ status: "ERROR", reason: `setup threw: ${e?.message ?? e}` })
  process.exit(0)
}

if ("skip" in cell) {
  out({ status: "SKIP", reason: cell.skip })
  process.exit(0)
}

const parity = cell.parity
if (!parity.ok && !timeFailing) {
  out({ status: "FAIL", reason: parity.reason, sizes: cell.sizes })
  process.exit(0)
}

const bench = new Bench({
  timestampProvider: "hrtimeNow",
  time: cell.iterations ? 0 : quick ? 300 : 700,
  warmupTime: cell.iterations ? 0 : quick ? 100 : 250,
  iterations: cell.iterations ?? 10,
  warmupIterations: cell.warmupIterations ?? 10,
  throws: true,
})
let sink: unknown
bench.add(caseId, () => { sink = cell.fn() }, { beforeEach: cell.beforeEach })
await bench.run()
const r: any = bench.tasks[0].result
if (r.state !== "completed") {
  out({ status: "ERROR", reason: `tinybench: ${r.state} ${r.error?.message ?? ""}` })
  process.exit(0)
}
const L = r.latency // milliseconds per iteration
const perUnit = (ms: number) => (ms * 1e6) / cell.units // ns per unit
out({
  status: parity.ok ? "OK" : "FAIL-TIMED",
  reason: parity.ok ? undefined : parity.reason,
  unit: cell.unit,
  units: cell.units,
  samples: L.samplesCount,
  p50: perUnit(L.p50),
  mean: perUnit(L.mean),
  min: perUnit(L.min),
  p99: perUnit(L.p99),
  rme: L.rme,
  sizes: cell.sizes,
  sink: typeof sink === "object" ? 1 : 0,
})
