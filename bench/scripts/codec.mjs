// Run from the repository root after installing both sets of dependencies.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { buildSync } from "esbuild"

const root = resolve(import.meta.dirname, "../..")
const base = process.env.BASELINE || "794825f"
const [worker, name, scenario, before] = process.argv.slice(2)
const frames = 120
const ids = Array.from({ length: 4096 }, (_, i) => "u" + i)
function fixture() {
  const units = Object.fromEntries(ids.map((id, i) => [id, { x: i % 256, y: i >> 8, hp: 100 }]))
  const types = { World: ["units", "tick"], Unit: ["x", "y", "hp"] }
  const world = { units, tick: 0 }
  const paths = ids.map((id) => "/units/" + id)
  const layout = { paths, fields: ["x", "y"], prefix: "/tick" }
  let seed = 0xcafe
  function random() {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return seed >>> 0
  }
  const batches = [],
    pairs = [],
    tuples = []
  for (let t = 0; t < frames; t++) {
    const patches = [{ op: "replace", path: "/tick", value: t + 1 }]
    const moves = new Uint32Array(48)
    const flat = [t + 1]
    const seen = new Set()
    for (let n = 0; n < 48; n++) {
      let id = (48 * t + n) % 4096
      if (scenario === "shuffled") {
        do {
          id = random() % 4096
        } while (seen.has(id))
      }
      seen.add(id)
      const x = scenario === "shuffled" ? random() % 256 : (id + t) % 256
      const y = scenario === "shuffled" ? random() % 256 : ((id >> 8) + t) % 256
      moves[n] = id | (x << 16) | (y << 24)
      flat.push(id, x, y)
      patches.push(
        { op: "replace", path: paths[id] + "/x", value: x },
        { op: "replace", path: paths[id] + "/y", value: y },
      )
    }
    batches.push(patches)
    pairs.push(moves)
    tuples.push(flat)
  }
  return { types, world, layout, batches, pairs, tuples }
}

function stats(times) {
  times.sort((a, b) => a - b)
  return [times[Math.ceil(times.length * 0.5) - 1], times[Math.ceil(times.length * 0.95) - 1]]
}

function measure(fn, samples, expected) {
  const times = []
  let sum = 0
  for (let round = -samples; round < samples; round++) {
    const start = performance.now()
    for (let i = 0; i < frames; i++) sum += fn(i)
    if (round >= 0) times.push(((performance.now() - start) * 1e6) / frames)
  }
  assert.equal(sum, 2 * samples * expected)
  return stats(times)
}

async function colyseus({ world, pairs }) {
  const { Schema, type, MapSchema, Encoder, Decoder } = await import("@colyseus/schema")
  class Unit extends Schema {}
  for (const key of ["x", "y", "hp"]) type("number")(Unit.prototype, key)
  class World extends Schema {}
  type({ map: Unit })(World.prototype, "units")
  type("number")(World.prototype, "tick")
  const state = new World({ units: new MapSchema(), tick: 0 })
  const entities = ids.map((key) => new Unit(world.units[key]))
  entities.forEach((unit, i) => state.units.set(ids[i], unit))
  Encoder.BUFFER_SIZE = 256 * 1024
  const writer = new Encoder(state)
  const reader = new Decoder(new World())
  reader.decode(writer.encodeAll())
  writer.discardChanges()
  let total = 0
  const times = []
  for (let i = 0; i < frames; i++) {
    state.tick = i + 1
    for (const word of pairs[i]) {
      const unit = entities[word & 65535]
      // Force both fields dirty even when a value equals the preceding state.
      unit.x = -1
      unit.y = -1
      unit.x = (word >>> 16) & 255
      unit.y = word >>> 24
    }
    const packet = writer.encode().slice()
    total += packet.length
    // Verification only. Colyseus' decoder applies updates, so never time it.
    reader.decode(packet)
    assert.equal(reader.state.tick, i + 1)
    for (const word of pairs[i]) {
      const u = reader.state.units.get(ids[word & 65535])
      assert.equal(u.x, (word >>> 16) & 255)
      assert.equal(u.y, word >>> 24)
    }
    for (let n = 0; n < 120; n++) writer.encode()
    const start = performance.now()
    let sum = 0
    for (let n = 0; n < 120; n++) sum += writer.encode().length
    times.push(((performance.now() - start) * 1e6) / 120)
    assert.equal(sum, 120 * packet.length)
    assert.deepEqual(writer.encode(), packet)
    writer.discardChanges()
  }
  return { bytes: total / frames, encode: stats(times) }
}

async function benchmark() {
  const data = fixture()
  if (name === "Colyseus") return colyseus(data)
  const { types, world, layout, batches, pairs, tuples } = data
  let encode, decode, packets
  let count = 97
  let samples = 40
  if (name.startsWith("PP")) {
    const baseline = await import(pathToFileURL(before))
    const { PatchEncoder, PatchDecoder } = name.startsWith("PP base")
      ? baseline
      : await import("../../dist/index.mjs")
    const enc = new PatchEncoder({ types }),
      dec = new PatchDecoder()
    const reference = new baseline.PatchEncoder({ types })
    const snap = enc.reset(world)
    assert.deepEqual(snap, reference.reset(world))
    dec.decodeState(snap)
    packets = batches.map((batch) => reference.encode(batch))
    const prefix = enc.prepareField("/tick")
    const fields = layout.paths.map((p) => [
      enc.prepareField(p + "/x"),
      enc.prepareField(p + "/y"),
    ])
    const prepared = batches.map((batch) =>
      batch.map(({ path, value }, i) => {
        if (!i) return { field: prefix, value }
        const id = Number(path.slice(8, -2))
        return { field: fields[id][(i - 1) % 2], value }
      }),
    )
    if (name === "PP locations") {
      const locations = new WeakMap()
      assert.deepEqual(enc.bindState(world, (value, loc) => locations.set(value, loc)), snap)
      const root = locations.get(world)
      const units = ids.map((key) => locations.get(world.units[key]))
      const batch = enc.beginBatch()
      function write(i) {
        batch.replaceAt(root, 1, i + 1)
        for (const word of pairs[i]) {
          const unit = units[word & 65535]
          batch.replaceAt(unit, 0, (word >>> 16) & 255)
          batch.replaceAt(unit, 1, word >>> 24)
        }
        return batch.finish()
      }
      for (let i = 0; i < frames; i++) {
        assert.deepEqual(write(i), packets[i])
        assert.deepEqual(dec.decode(packets[i]), batches[i])
      }
      encode = (i) => write(i).length
      decode = (i) => dec.decode(packets[i]).length
      samples = 100
    } else if (name.endsWith(" patches")) {
      for (let i = 0; i < frames; i++) {
        assert.deepEqual(enc.encode(batches[i]), packets[i])
        assert.deepEqual(dec.decode(packets[i]), batches[i])
      }
      encode = (i) => enc.encode(batches[i]).length
      decode = (i) => dec.decode(packets[i]).length
      samples = 100
    } else if (name === "PP pairs" || name === "PP into") {
      const tx = enc.prepareBytePairs(layout),
        rx = dec.prepareBytePairs(layout)
      const bytes = new Uint8Array(tx.maxBytes(48)),
        out = new Uint32Array(48)
      count = 48
      for (let i = 0; i < frames; i++) {
        assert.deepEqual(tx.encode(pairs[i], i + 1), packets[i])
        assert.deepEqual(bytes.subarray(0, tx.encodeInto(pairs[i], bytes, i + 1)), packets[i])
        assert.equal(rx.decodeInto(packets[i], out), 48)
        assert.equal(rx.prefixValue, i + 1)
        assert.deepEqual(out, pairs[i])
      }
      encode =
        name === "PP pairs"
          ? (i) => tx.encode(pairs[i], i + 1).length
          : (i) => tx.encodeInto(pairs[i], bytes, i + 1)
      decode = (i) => rx.decodeInto(packets[i], out)
      samples = 500
    } else {
      for (let i = 0; i < frames; i++) {
        assert.deepEqual(enc.encodePrepared(prepared[i]), packets[i])
        assert.deepEqual(dec.decode(packets[i]), batches[i])
      }
      encode = (i) => enc.encodePrepared(prepared[i]).length
      decode = (i) => dec.decode(packets[i]).length
      samples = 250
    }
  } else {
    const [codec, shape] = name.split(" ")
    const values = shape === "tuples" ? tuples : batches
    count = values[0].length
    let write, read
    if (codec === "JSON") {
      write = (v) => Buffer.from(JSON.stringify(v))
      read = (b) => JSON.parse(b.toString())
    } else if (codec === "MessagePack") {
      const mod = await import("@msgpack/msgpack")
      const enc = new mod.Encoder(),
        dec = new mod.Decoder()
      write = (v) => enc.encode(v)
      read = (b) => dec.decode(b)
    } else if (codec === "Avro") {
      const avro = (await import("avsc")).default
      const schema = avro.Type.forSchema({ type: "array", items: "int" })
      write = (v) => schema.toBuffer(v)
      read = (b) => schema.fromBuffer(b)
    } else if (codec === "Notepack") {
      const mod = (await import("notepack.io")).default
      write = mod.encode
      read = mod.decode
    } else {
      const mod = await import(codec === "CBOR" ? "cbor-x" : "msgpackr")
      const serializer =
        codec === "CBOR"
          ? new mod.Encoder({ useRecords: false })
          : new mod.Packr({ useRecords: false })
      write = (v) => serializer.encode(v)
      read = (b) => serializer.decode(b)
    }
    packets = values.map((v) => write(v))
    for (let i = 0; i < frames; i++) assert.deepEqual(read(packets[i]), values[i])
    encode = (i) => write(values[i]).length
    decode = (i) => read(packets[i]).length
  }
  const bytes = packets.reduce((n, p) => n + p.length, 0)
  return {
    bytes: bytes / frames,
    encode: measure(encode, samples, bytes),
    decode: measure(decode, samples, count * frames),
  }
}

if (worker === "--worker") {
  console.log(JSON.stringify(await benchmark()))
} else {
  const dir = mkdtempSync(join(tmpdir(), "patchpack-codec-"))
  try {
    const sha = execFileSync("git", ["rev-parse", "--verify", base + "^{commit}"], {
      cwd: root,
      encoding: "utf8",
    }).trim()
    const archive = execFileSync("git", ["archive", sha, "src"], { cwd: root })
    execFileSync("tar", ["-xf", "-", "-C", dir], { input: archive })
    const file = join(dir, "base.mjs")
    buildSync({
      entryPoints: [join(dir, "src/index.ts")],
      outfile: file,
      bundle: true,
      target: "es2020",
      platform: "neutral",
      format: "esm",
      legalComments: "none",
    })
    const names = process.env.PP_SUMMARY === "1" ? [
      "PP current patches", "PP locations", "PP into", "Colyseus",
    ] : [
      "PP base patches",
      "PP current patches",
      "PP base",
      "PP current",
      "PP locations",
      "PP pairs",
      "PP into",
      "Colyseus",
      ...["JSON", "MessagePack", "msgpackr", "CBOR", "Notepack"].flatMap((c) => [
        c + " patches",
        c + " tuples",
      ]),
      "Avro tuples",
    ]
    const report = { node: process.version, v8: process.versions.v8, base: sha, results: {} }
    for (const mode of ["ordered", "shuffled"]) {
      const rows = (report.results[mode] = {})
      for (const name of names) rows[name] = []
      for (let n = 0; n < 6; n++) {
        const order = n % 2 ? [...names].reverse() : names
        for (const name of order) {
          const raw = execFileSync(
            process.execPath,
            [import.meta.filename, "--worker", name, mode, file],
            { encoding: "utf8", cwd: root },
          )
          rows[name].push(JSON.parse(raw))
        }
        console.log(mode, n + 1)
      }
      const median = (values) => {
        const a = values.sort((a, b) => a - b)
        return (a[2] + a[3]) / 2
      }
      console.table(
        Object.fromEntries(
          names.map((name) => {
            const row = rows[name]
            const time = (key, i) =>
              row[0][key] ? Math.round(median(row.map((r) => r[key][i]))) : null
            return [
              name,
              {
                encodeNs: time("encode", 0),
                encodeP95: time("encode", 1),
                decodeNs: time("decode", 0),
                decodeP95: time("decode", 1),
                bytes: +row[0].bytes.toFixed(1),
              },
            ]
          }),
        ),
      )
    }
    const output = resolve(process.argv[2] ?? join(root, "bench/results/codec.json"))
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, JSON.stringify(report, null, 2) + "\n")
  } finally {
    rmSync(dir, { recursive: true })
  }
}
