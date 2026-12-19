import { PatchEncoder, PatchDecoder } from "patchpack"
import { writeFileSync } from "node:fs"
import assert from "node:assert/strict"

const [scenario, output] = process.argv.slice(2)
const encoder = new PatchEncoder({ types: { World: ["units", "tick"], Unit: ["x", "y", "hp"] } })
const units = {}
for (let id = 0; id < 4096; id++) units["u" + id] = { x: id % 256, y: id >> 8, hp: 100 }
const snapshot = encoder.reset({ units, tick: 0 })
const decoder = new PatchDecoder()
decoder.decodeState(snapshot)
const tickField = encoder.prepareField("/tick")
const fields = Array.from({ length: 4096 }, (_, id) => [
  encoder.prepareField("/units/u" + id + "/x"), encoder.prepareField("/units/u" + id + "/y")
])
const packets = [], batches = [], moves = []
let seed = 0xcafe
function random() {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return seed >>> 0
}
for (let t = 0; t < 120; t++) {
  const batch = [{ field: tickField, value: t + 1 }]
  const ids = new Set()
  const records = new Uint32Array(48)
  for (let i = 0; i < 48; i++) {
    let id = (48 * t + i) % 4096
    if (scenario === "shuffled") {
      do { id = random() % 4096 } while (ids.has(id))
    }
    ids.add(id)
    const x = scenario === "shuffled" ? random() % 256 : (id + t) % 256
    const y = scenario === "shuffled" ? random() % 256 : ((id >> 8) + t) % 256
    batch.push({ field: fields[id][0], value: x }, { field: fields[id][1], value: y })
    records[i] = (id + 2) | x << 16 | y << 24
  }
  batches.push(batch)
  moves.push(records)
  packets.push(encoder.encodePrepared(batch))
  const operations = decoder.decode(packets[t])
  assert.equal(operations.length,97)
  assert.deepEqual(operations[0],{op:"replace",path:"/tick",value:t+1})
  let index=1
  for (const word of records) {
    const prefix = "/units/u" + ((word & 65535) - 2)
    assert.deepEqual(operations[index++],{op:"replace",path:prefix+"/x",value:word >>> 16 & 255})
    assert.deepEqual(operations[index++],{op:"replace",path:prefix+"/y",value:word >>> 24})
  }
}
if (output) {
  const lines = [Buffer.from(snapshot).toString("hex")]
  for (const [i, packet] of packets.entries())
    lines.push(Buffer.from(packet).toString("hex") + " " + moves[i].join(","))
  writeFileSync(output, lines.join("\n") + "\n")
}
let sink = 0
function measure(fn) {
  const times = []
  for (let round = -100; round < 500; round++) {
    const start = performance.now()
    for (let i = 0; i < 120; i++) sink += fn(i)
    if (round >= 0) times.push((performance.now() - start) * 1e6 / 120)
  }
  times.sort((a,b) => a-b)
  return [times[249],times[474]]
}
const encode = measure(i => encoder.encodePrepared(batches[i]).length)
const decode = measure(i => decoder.decode(packets[i]).length)
const bytes = packets.reduce((n, b) => n + b.length, 0)
assert.equal(sink, 600 * (bytes + 120*97))

// Same narrow operation profile and caller-provided buffers as the native PoCs.
const dst = new Uint8Array(488)
const result = new Uint32Array(48)
function writePairs(tick, input) {
  if (tick >= 128 || input.length !== 48) throw Error()
  dst[0] = 33
  dst[1] = 0
  dst[2] = tick
  let p = 3
  for (let i = 0; i < 48; i++) {
    const id = input[i] & 65535, x = input[i] >>> 16 & 255, y = input[i] >>> 24
    if (id < 2 || id >= 4098) throw Error()
    dst[p++] = 32
    if (id >= 128) {
      dst[p++] = id | 128
      dst[p++] = id >> 7
    } else dst[p++] = id
    if (x >= 128) {
      dst[p++] = 197
      dst[p++] = x
      dst[p++] = 1
    } else dst[p++] = x
    dst[p++] = 49
    if (y >= 128) {
      dst[p++] = 197
      dst[p++] = y
      dst[p++] = 1
    } else dst[p++] = y
  }
  return p
}
function readPairs(src) {
  if (src.length < 3 || src[0] !== 33 || src[1] !== 0 || src[2] >= 128) throw Error()
  let p = 3
  for (let i = 0; i < 48; i++) {
    if (src[p++] !== 32) throw Error()
    let id = src[p++]
    if (id >= 128) {
      if (!src[p]) throw Error()
      id = (id & 127) | src[p++] << 7
    }
    if (id < 2 || id >= 4098) throw Error()
    let x = src[p++]
    if (x >= 128) {
      if (x !== 197 || src[p] < 128 || src[p+1] !== 1) throw Error()
      x = src[p]
      p += 2
    }
    if (src[p++] !== 49) throw Error()
    let y = src[p++]
    if (y >= 128) {
      if (y !== 197 || src[p] < 128 || src[p+1] !== 1) throw Error()
      y = src[p]
      p += 2
    }
    result[i] = id | x << 16 | y << 24
  }
  if (p !== src.length) throw Error()
  return src[2]
}
for (const [i, packet] of packets.entries()) {
  assert.deepEqual(dst.subarray(0,writePairs(i+1,moves[i])), packet)
  assert.equal(readPairs(packet),i+1)
  assert.deepEqual(result,moves[i])
}
const pairEncode = measure(i => writePairs(i+1,moves[i]))
const pairDecode = measure(i => readPairs(packets[i]))
const ownedEncode = measure(i => dst.slice(0,writePairs(i+1,moves[i])).length)
assert.deepEqual(result,moves.at(-1))
console.log(JSON.stringify({encode,decode,pairEncode,ownedEncode,pairDecode,bytes:bytes/120}))
