// Node 26. Run npm --prefix bench run bench:incremental from the repository root.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { PatchEncoder, PatchDecoder } from "../../dist/index.mjs"
import { changes, types, options, paths, world } from "../fixtures/changes.ts"

const now = () => performance.now() * 1e6
const median = (values) => {
  const a = [...values].sort((a, b) => a - b)
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2
}

function run(size, incremental) {
  const state = world(size)
  const list = paths(size)
  const enc = new PatchEncoder({ types }),
    dec = new PatchDecoder()
  const ref = new PatchEncoder({ types }),
    plain = new PatchDecoder()
  plain.decodeState(ref.reset(state))
  const bytes = new Uint8Array(1024),
    output = new Uint32Array(48)
  const words = new Uint32Array(48)
  let tx, rx
  function prepare(codec) {
    if (!incremental) return codec.prepareBytePairs({ ...options, paths: list })
    const plan = codec.createBytePairs(options)
    for (let i = 0; i < list.length; i++) plan.register(i, list[i])
    return plan
  }
  const metrics = {}
  let measuring = false
  function record(name, encode, decode, sender, receiver, length) {
    if (!measuring) return
    const row = (metrics[name] ??= [[], [], [], [], []])
    const sample = [encode, decode, sender, receiver, length]
    sample.forEach((value, k) => row[k].push(value))
  }
  function movement(name, tick, verify, rounds) {
    const patches = [{ op: "replace", path: options.prefix, value: tick }]
    for (let i = 0; i < 48; i++) {
      const index = i === 0 ? list.length - 1 : i === 1 ? size : (tick * 47 + i) % size
      const x = (tick + i * 23) & 255,
        y = (tick * 3 + i * 37) & 255
      words[i] = index | (x << 16) | (y << 24)
      if (verify)
        patches.push(
          { op: "replace", path: list[index] + "/x", value: x },
          { op: "replace", path: list[index] + "/y", value: y },
        )
    }
    const length = tx.encodeInto(words, bytes, tick)
    const packet = bytes.subarray(0, length)
    if (verify) {
      assert.deepEqual(packet, ref.encode(patches))
      assert.deepEqual(plain.decode(packet), patches)
      assert.equal(rx.decodeInto(packet, output), 48)
      assert.deepEqual(output, words)
      assert.equal(rx.prefixValue, tick)
    }
    let written = 0,
      read = 0
    const start = now()
    for (let j = 0; j < rounds; j++) written += tx.encodeInto(words, bytes, tick)
    const mid = now()
    for (let j = 0; j < rounds; j++) read += rx.decodeInto(packet, output)
    const end = now()
    assert.equal(written, length * rounds)
    assert.equal(read, 48 * rounds)
    record(name, (mid - start) / rounds, (end - mid) / rounds, 0, 0, length)
  }
  function reset() {
    const a = now()
    const snapshot = enc.reset(state)
    const b = now()
    dec.decodeState(snapshot)
    const c = now()
    tx = prepare(enc)
    const d = now()
    rx = prepare(dec)
    record("root reset", b - a, c - b, d - c, now() - d, snapshot.length)
  }
  reset()
  const samples = size > 1024 ? 40 : 200
  for (let n = -20; n < samples; n++) {
    measuring = n >= 0
    const verify = n === -20
    movement("steady pairs", n + 21, verify, 256)
    for (const { name, edits, action } of changes) {
      const a = now()
      const packet = enc.encode(edits)
      const b = now()
      const decoded = dec.decode(packet)
      const c = now()
      if (verify) {
        assert.deepEqual(packet, ref.encode(edits))
        assert.deepEqual(plain.decode(packet), edits)
        assert.deepEqual(decoded, edits)
      }
      if (action === "join") list.push("/units/guest")
      if (action === "leave") list.pop()
      if (action === "shift") list[size] = "/squad/1"
      if (action === "restore") list[size] = "/squad/0"
      // Notifications run inside encode/decode. External maintenance is separate.
      let sender = 0,
        receiver = 0
      if (action === "prefix" || (!incremental && action !== "keep")) {
        const start = now()
        tx = prepare(enc)
        const middle = now()
        rx = prepare(dec)
        sender = middle - start
        receiver = now() - middle
      } else if (action === "join" || action === "refresh" || action === "squad") {
        const index = action === "squad" ? size : size + 1
        const start = now()
        tx.register(index, list[index])
        const middle = now()
        rx.register(index, list[index])
        sender = middle - start
        receiver = now() - middle
      }
      record(name, b - a, c - b, sender, receiver, packet.length)
      movement("pairs after edits", n + 21, verify, 16)
    }
    if (n % 4 === 0) reset()
  }
  return Object.fromEntries(Object.entries(metrics).map(([key, row]) => [key, row.map(median)]))
}

if (process.argv[2] === "worker") {
  console.log(JSON.stringify(run(Number(process.argv[3]), process.argv[4] === "local")))
} else {
  const results = {}
  for (const size of [128, 4096]) {
    const runs = (results[size] = { fixed: [], local: [] })
    for (let n = 0; n < 6; n++) {
      for (const mode of n % 2 ? ["local", "fixed"] : ["fixed", "local"]) {
        runs[mode].push(
          JSON.parse(
            execFileSync(process.execPath, [import.meta.filename, "worker", size, mode], {
              encoding: "utf8",
            }),
          ),
        )
      }
    }
    const summary = {}
    for (const name of Object.keys(runs.fixed[0])) {
      const row = (summary[name] = {})
      for (const mode of ["fixed", "local"]) {
        const records = runs[mode].map((r) => r[name])
        assert.equal(records[0][4], runs.fixed[0][name][4])
        row[mode + "Enc"] = Math.round(median(records.map((r) => r[0])))
        row[mode + "Dec"] = Math.round(median(records.map((r) => r[1])))
        row[mode + "Setup"] = Math.round(median(records.map((r) => r[2] + r[3])))
      }
      row.bytes = runs.fixed[0][name][4]
    }
    console.log(size)
    console.table(summary)
  }
  const dir = new URL("../results/", import.meta.url)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    new URL("incremental.json", dir),
    JSON.stringify({ node: process.version, results }, null, 2),
  )
}
