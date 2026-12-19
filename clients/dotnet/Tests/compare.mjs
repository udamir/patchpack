import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PatchDecoder, PatchEncoder } from "patchpack"

function javascript(file, fixture) {
  const size = 4096, frames = 120, movers = 48
  const options = { types: { World: ["units", "tick"], Unit: ["x", "y", "hp"] } }
  const units = {}
  for (let i = 0; i < size; i++) units["u" + i] = { x: i % 256, y: i >> 8, hp: 100 }
  const world = { units, tick: 0 }
  const encoder = new PatchEncoder(options)
  const snapshot = encoder.reset(world)
  const batches = [], packets = []
  const replica = new PatchDecoder()
  const state = replica.bindState(snapshot)
  const prepare = (encoder, batch) => batch.map(({ path, value }) => ({ field: encoder.prepareField(path), value }))
  for (let tick = 0; tick < frames; tick++) {
    const batch = [{ op: "replace", path: "/tick", value: tick + 1 }]
    for (let n = 0; n < movers; n++) {
      const id = (tick * movers + n) % size
      batch.push({ op: "replace", path: "/units/u" + id + "/x", value: (id + tick) % 256 })
      batch.push({ op: "replace", path: "/units/u" + id + "/y", value: ((id >> 8) + tick) % 256 })
    }
    const packet = encoder.encode(batch)
    assert.deepEqual(encoder.encodePrepared(prepare(encoder, batch)), packet)
    replica.applyBound(packet)
    assert.equal(state.tick, tick + 1)
    for (let n = 0; n < movers; n++) {
      const unit = state.units["u" + ((tick * movers + n) % size)]
      assert.equal(unit.x, batch[n * 2 + 1].value)
      assert.equal(unit.y, batch[n * 2 + 2].value)
    }
    batches.push(batch)
    packets.push(packet)
  }
  writeFileSync(file, [snapshot, ...packets].map(b => Buffer.from(b).toString("base64")).join("\n") + "\n")

  if (fixture) {
    const ids = new Map()
    const lines = packets.map((packet, i) => {
      const pairs = batches[i].flatMap(({ path, value }) => {
        if (!ids.has(path)) ids.set(path, ids.size)
        return [ids.get(path), value]
      })
      return Buffer.from(packet).toString("hex") + " " + pairs.join(",")
    })
    writeFileSync(fixture, [JSON.stringify(options), JSON.stringify(world), Buffer.from(snapshot).toString("hex"),
      JSON.stringify([...ids.keys()]), JSON.stringify([...ids.values()]), JSON.stringify(state), ...lines].join("\n") + "\n")
    return
  }

  const results = {}
  function measure(name, count, setup, operation) {
    setup()
    for (let i = 0; i < Math.min(count, 4000); i++) operation(i)
    setup()
    const samples = new Float64Array(count)
    for (let i = 0; i < count; i++) {
      const start = performance.now()
      operation(i)
      samples[i] = (performance.now() - start) * 1000
    }
    samples.sort()
    results[name] = [samples[count / 2], samples[Math.ceil(count * .95) - 1]]
  }
  const direct = new PatchDecoder(), materializing = new PatchDecoder()
  const writer = new PatchEncoder(options)
  const noop = () => {}
  measure("Snapshot encode", 140, noop, () => writer.reset(world))
  measure("Snapshot decode", 140, noop, () => direct.bindState(snapshot))
  measure("World update encode", 24000, () => writer.reset(world), i => writer.encode(batches[i % frames]))
  const prepared = batches.map(batch => prepare(writer, batch))
  measure("Prepared world encode", 24000, noop, i => writer.encodePrepared(prepared[i % frames]))
  measure("World update apply", 24000, () => direct.bindState(snapshot), i => direct.applyBound(packets[i % frames]))
  measure("World decode to patches", 12000, () => materializing.decodeState(snapshot), i => materializing.decode(packets[i % frames]))
  console.log(JSON.stringify(results))
}

function compare() {
  const dir = mkdtempSync(join(tmpdir(), "patchpack-bench-"))
  const js = join(dir, "js"), cs = join(dir, "cs")
  const runs = []
  try {
    for (let i = 0; i < 6; i++) {
      const run = {}
      for (const file of i % 2 ? [cs, js] : [js, cs]) {
        if (file === js) {
          run.js = JSON.parse(execFileSync(process.execPath, [import.meta.filename, "--worker", file]))
        } else {
          const output = execFileSync("dotnet", ["clients/dotnet/Tests/bin/Release/net10.0/Conformance.dll", "--bench", file], { encoding: "utf8" })
          if (!i) console.log(process.version, output.split("\n").slice(0, 2).join("\n"))
          run.cs = Object.fromEntries([...output.matchAll(/^(.+?) +([\d.]+) +([\d.]+) +\d+\s*$/gm)]
            .map(([, name, median, tail]) => [name, [+median, +tail]]))
        }
      }
      const lines = path => readFileSync(path, "utf8").trim().split(/\r?\n/)
      const a = lines(js), b = lines(cs)
      assert.equal(a.length, 121)
      assert.equal(b.length, a.length)
      a.forEach((value, frame) => assert.ok(value === b[frame], "Wire mismatch at frame " + frame))
      console.log(i + 1, JSON.stringify(run))
      runs.push(run)
    }
    for (const name of Object.keys(runs[0].js)) {
      const summary = lang => [0, 1].map(index => {
        const times = runs.map(run => run[lang][name][index]).sort((a, b) => a - b)
        return ((times[2] + times[3]) / 2).toFixed(2) + " [" + times[0].toFixed(2) + "–" + times[5].toFixed(2) + "]"
      })
      console.log(name, "JS", ...summary("js"), "C#", ...summary("cs"))
    }
  } finally {
    rmSync(dir, { recursive: true })
  }
}

if (process.argv[2] === "--worker") javascript(process.argv[3], process.argv[4])
else compare()
