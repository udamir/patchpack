import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const out = process.env.PP_BUILD ?? join(import.meta.dirname, ".build")
const tmp = mkdtempSync(join(tmpdir(), "pp-world-"))
const world = join(tmp, "world")
const golden = join(tmp, "golden")
const wire = join(tmp, "wire")
const worker = "clients/dotnet/Tests/compare.mjs"
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" }).trim()
const parity = () => assert.ok(readFileSync(golden).equals(readFileSync(wire)), "wire mismatch")
const prepared = "Prepared world encode"
const replay = "World update apply"
function js() {
  const stats = JSON.parse(run(process.execPath, worker, "--worker", wire))
  parity()
  return [...stats[prepared], ...stats[replay]]
}
function csharp() {
  const output = run("dotnet", "clients/dotnet/Tests/bin/Release/net10.0/Conformance.dll", "--bench", wire)
  parity()
  const row = name => output.split("\n").find(x => x.startsWith(name)).slice(name.length).trim().split(/\s+/).map(Number)
  assert.equal(row(replay)[2], 0, "C# direct replay allocated")
  return [...row(prepared).slice(0, 2), ...row(replay).slice(0, 2)]
}
const native = (...args) => () => run(...args).split(/\s+/).map(Number)
const clients = {
  JS: js,
  "C#": csharp,
  "C++": native(join(out, "cpp"), world),
  Java: native("java", "-Djava.library.path=" + out, "-cp", out, "patchpack.Bench", world),
  Swift: native(join(out, "swift"), world),
  Dart: native(join(out, "dart"), world, join(out, "libpatchpack.dylib")),
}
const names = Object.keys(clients)
const results = []
try {
  run(process.execPath, worker, "--worker", golden, world)
  for (let i = 0; i < names.length; i++) {
    const round = {}
    for (const name of names) {
      const row = clients[name]()
      assert.ok(row.length === 4 && row.every(t => Number.isFinite(t) && t > 0))
      round[name] = row
    }
    results.push(round)
    console.log(JSON.stringify(round))
    names.push(names.shift())
  }
  console.log("Median µs [min, max] across six processes: encode p50/p95, replay p50/p95")
  for (const name of names) {
    console.log(name, ...[0, 1, 2, 3].map(idx => {
      const times = results.map(round => round[name][idx]).sort((a, b) => a - b)
      return [0.5 * (times[2] + times[3]), times[0], times[5]].map(t => t.toFixed(3)).join("/")
    }))
  }
} finally {
  rmSync(tmp, { recursive: true })
}
