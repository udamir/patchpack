import { writeFileSync, readFileSync } from "node:fs"
import assert from "node:assert/strict"
import { PatchDecoder, PatchEncoder, applyDecodedPatches } from "../dist/index.mjs"

const hex = bytes => Buffer.from(bytes).toString("hex")
const bytes = value => new Uint8Array(Buffer.from(value, "hex"))
const binary = { $wire: "bytes", hex: "00017fff" }
const invalidDate = { $wire: "date", ms: null }
const date = { $wire: "date", ms: 1735689600123 }
const undef = { $wire: "undefined" }

function unpack(value) {
  if (Array.isArray(value)) return value.map(unpack)
  if (value === null || typeof value !== "object") return value
  switch (value.$wire) {
    case "bytes": return bytes(value.hex)
    case "date": return new Date(value.ms ?? NaN)
    case "undefined": return undefined
    case "number": return Number(value.value)
    default: return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, unpack(child)]))
  }
}

function pack(value) {
  if (value === undefined) return undef
  if (typeof value === "number" && !Number.isFinite(value)) return { $wire: "number", value: String(value) }
  if (value instanceof Uint8Array) return { $wire: "bytes", hex: hex(value) }
  if (value instanceof Date) return { $wire: "date", ms: Number.isNaN(+value) ? null : +value }
  if (Array.isArray(value)) return value.map(pack)
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).filter(([, child]) => child !== undefined).map(([key, child]) => [key, pack(child)]))
  return value
}

const valueCases = [
  ["small-scalars", [null, undef, false, true, 0, 127, 128, -1, -32, -33, 1.5, 0.1, 268435456, 9007199254740991, -9007199254740991]],
  ["unicode-and-binary", { "": "", "a/~": "🚀é", long: "界".repeat(34), binary, invalidDate, date }],
  ["special-floats", [{ $wire: "number", value: "NaN" }, { $wire: "number", value: "Infinity" }, { $wire: "number", value: "-Infinity" }]],
].map(([name, value]) => {
  const wire = new PatchEncoder().encodeValue(unpack(value))
  return { name, value, hex: hex(wire), expected: pack(new PatchDecoder().decodeValue(wire)) }
})

function session(name, initial, updates, options = {}, rejoin = -1) {
  const { omitDeclarations = false, ...codecOptions } = options
  const declarations = { types: !omitDeclarations }
  const encoder = new PatchEncoder(codecOptions)
  const decoder = new PatchDecoder({ types: codecOptions.types, strings: codecOptions.strings })
  let state = unpack(initial)
  const snapshot = encoder.reset(state, declarations)
  const reader = new PatchDecoder({ types: codecOptions.types, strings: codecOptions.strings })
  reader.decodeState(snapshot)
  let replica = decoder.bindState(snapshot)
  const expectedInitial = pack(state)
  assert.deepEqual(pack(replica), expectedInitial)
  const result = {
    name, options, initial, expectedInitial, snapshot: hex(snapshot),
    frames: updates.map((patches, index) => {
      const operations = patches.map(unpack)
      const frame = encoder.encode(operations)
      const decoded = reader.decode(frame)
      applyDecodedPatches(state, decoded)
      decoder.applyBound(frame)
      const expected = pack(state)
      assert.deepEqual(pack(replica), expected)
      const step = { patches, decoded: pack(decoded), hex: hex(frame), expected }
      if (index === rejoin) {
        const late = encoder.snapshot(state, declarations)
        step.lateSnapshot = hex(late)
        replica = decoder.bindState(late)
        assert.deepEqual(pack(replica), expected)
      }
      return step
    }),
  }
  return result
}

const declarations = { types: { World: ["units", "tick"], Unit: ["x", "y", "name", "fx"] }, strings: ["idle", "run"] }
const typedState = { units: { a: { x: 5, y: 1, name: "idle" }, b: { x: 8, y: 2, name: "🦊" } }, tick: 0 }
const typedUpdates = [
  [{ op: "replace", path: "/units/a/x", value: 7 }, { op: "replace", path: "/units/a/name", value: "run", oldValue: "idle" }],
  [{ op: "remove", path: "/units/a", oldValue: { x: 7 } }, { op: "add", path: "/units/c", value: { x: 2, y: 2, name: "idle", fx: binary } }],
  [{ op: "replace", path: "/tick", value: 9 }, { op: "replace", path: "/units/c/x", value: 4 }],
]
const map = Object.fromEntries(Array.from({ length: 33 }, (_, i) => ["k" + i, { shared: i }]))
const sessions = [
  session("golden-hp", { hp: 7 }, [[{ op: "replace", path: "/hp", value: 8 }]]),
  session("typed-and-declared-strings", typedState, typedUpdates, declarations),
  session("preconfigured-and-late-join", typedState, typedUpdates, { ...declarations, omitDeclarations: true }, 1),
  session("map-compaction-and-id-reuse", { map, "a/~": [1, { shared: 2 }, undef] }, [
    Array.from({ length: 18 }, (_, i) => ({ op: "remove", path: "/map/k" + i })),
    [{ op: "add", path: "/a~1~0/1", value: { shared: 3 } }, { op: "add", path: "/map/fresh", value: { shared: 35 } }],
    [{ op: "replace", path: "/map/k21/shared", value: -7 }, { op: "replace", path: "/a~1~0/2/shared", value: 123 }],
  ], { maxKeys: 40 }, 0),
  session("absent-map-slots-and-extended-index", { absent: undef, items: Array.from({ length: 18 }, (_, i) => i) }, [
    [{ op: "add", path: "/absent", value: null }, { op: "replace", path: "/items/17", value: 0.1, oldValue: 17 }],
    [{ op: "add", path: "/items/-", value: 123 }, { op: "remove", path: "/items/0", oldValue: 0 }],
  ], { maxKeys: 0 }),
]
assert.equal(sessions[0].snapshot, "f05003d106076870")
assert.equal(sessions[0].frames[0].hex, "200008")

// The golden session with a fixed epoch of 42, added to the header and to each patch.
const epoch = { snapshot: "f0d002032ad106076870", frame: "2a200008", stale: "29200008", expected: { hp: 8 } }
const checked = new PatchDecoder()
checked.bindState(bytes(epoch.snapshot))
assert.throws(() => checked.applyBound(bytes(epoch.stale)), { code: "OUT_OF_SYNC" })
checked.applyBound(bytes(epoch.frame))

const invalidValues = ["", "c58000", "c58080808080808010", "cf", "0102", "8100a0"]
for (const wire of invalidValues) assert.throws(() => new PatchDecoder().decodeValue(bytes(wire)), { code: "MALFORMED" })

const file = new URL("fixtures.json", import.meta.url)
const json = JSON.stringify({ fixtureVersion: 1, values: valueCases, sessions, epoch, invalidValues }, null, 2) + "\n"
if (process.argv.includes("--check")) assert.equal(readFileSync(file, "utf8"), json, "Regenerate conformance/fixtures.json")
else writeFileSync(file, json)
