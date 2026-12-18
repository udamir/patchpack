import { describe, test, expect, vi } from "vite-plus/test"

import { PatchEncoder, PatchDecoder, type JsonPatch } from "../src/index"
import { MAX_CLOCK, NodeTable } from "../src/schema/nodes"
import { MAX_DEPTH } from "../src/codec/tags"
import { bytes, errorOf, compareSchema, internals } from "./helpers"

// JSON pointers: strictness of encoded paths, decoded paths and the decoder's path cache.
// Regression tests, named by the behaviour they pin.

describe("RFC 6902 / 6901 strictness", () => {
  test.each([true, false])("replace and remove need a present typed prop (codegen %s)", (codegen) => {
    const enc = new PatchEncoder({ types: { P: ["x", "y"] }, codegen })
    const dec = new PatchDecoder({ codegen })
    dec.decodeState(enc.reset({ p: { x: 1 } }))
    errorOf(() => enc.encode({ op: "replace", path: "/p/y", value: 2 }), "BAD_PATH")
    errorOf(() => enc.encode({ op: "remove", path: "/p/y" }), "BAD_PATH")
    expect(dec.decode(enc.encode({ op: "remove", path: "/p/x" }))).toStrictEqual([{ op: "remove", path: "/p/x" }])
    errorOf(() => enc.encode({ op: "remove", path: "/p/x" }), "BAD_PATH")
    errorOf(() => enc.encode({ op: "replace", path: "/p/x", value: 9 }), "BAD_PATH")
    expect(dec.decode(enc.encode({ op: "add", path: "/p/x", value: 9 }))).toStrictEqual([{ op: "add", path: "/p/x", value: 9 }])
    expect(dec.decode(enc.encode({ op: "replace", path: "/p/x", value: undefined }))).toStrictEqual([{ op: "replace", path: "/p/x", value: undefined }])
    errorOf(() => enc.encode({ op: "remove", path: "/p/x" }), "BAD_PATH")
    // a late joiner gets the same presence
    const late = new PatchDecoder({ codegen })
    expect(late.decodeState(enc.snapshot({ p: {} }))).toStrictEqual({ p: {} })
    const add = enc.encode({ op: "add", path: "/p/y", value: { k: 1 } })
    expect(late.decode(add)).toStrictEqual([{ op: "add", path: "/p/y", value: { k: 1 } }])
    expect(dec.decode(add)).toStrictEqual([{ op: "add", path: "/p/y", value: { k: 1 } }])
    const remove = enc.encode({ op: "remove", path: "/p/y" })
    expect(dec.decode(remove)).toStrictEqual([{ op: "remove", path: "/p/y" }])
    expect(late.decode(remove)).toStrictEqual([{ op: "remove", path: "/p/y" }])
    // a snapshot state that differs in presence
    errorOf(() => enc.snapshot({ p: { x: 1 } }), "OUT_OF_SYNC")
    errorOf(() => enc.snapshot({ p: { y: { k: 1 } } }), "OUT_OF_SYNC")
    // the decoder rejects replace / remove of an absent prop (hand-made: replace prop 0 of node 1): a missed message
    errorOf(() => late.decode(new Uint8Array([0x20, 0x01, 0x05])), "OUT_OF_SYNC")
  })

  test("presence through toJSON, functions and symbols", () => {
    const enc = new PatchEncoder({ types: { P: ["x", "y"] } })
    const dec = new PatchDecoder()
    const state = { p: { x: { toJSON: () => undefined }, y: () => 1 } }
    expect(dec.decodeState(enc.reset(state))).toStrictEqual({ p: {} })
    errorOf(() => enc.encode({ op: "replace", path: "/p/x", value: 1 }), "BAD_PATH")
    expect(new PatchDecoder().decodeState(enc.snapshot({ p: { x: { toJSON: () => undefined }, y: Symbol("s") } }))).toStrictEqual({ p: {} })
    errorOf(() => enc.snapshot({ p: { x: 1 } }), "OUT_OF_SYNC")
    errorOf(() => enc.snapshot({ p: { x: new Date(1) } }), "OUT_OF_SYNC")
    dec.decode(enc.encode({ op: "add", path: "/p/x", value: { toJSON: () => undefined } }))
    errorOf(() => enc.encode({ op: "remove", path: "/p/x" }), "BAD_PATH")
  })

  test("paths start with a slash; the root path keeps its own error", () => {
    const enc = new PatchEncoder()
    enc.reset({ a: { b: 1 } })
    expect(errorOf(() => enc.encode({ op: "replace", path: "a/b", value: 2 }), "BAD_PATH").message).toContain('must start with "/"')
    expect(errorOf(() => enc.encode({ op: "replace", path: "", value: 2 }), "BAD_PATH").message).toContain("call reset(state)")
  })
})

describe("decoder paths after array shifts", () => {
  test("a shift renames only the paths below the shifted array", () => {
    const DEPTH = MAX_DEPTH - 2
    let deep: object = { v: 0 }
    for (let i = 0; i < DEPTH - 2; i++) { deep = { c: deep } }
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [{}], d: deep }))
    const leaf = "/d" + "/c".repeat(DEPTH - 2) + "/v"
    /** paths the decoder computes (not taken from its cache) while it decodes 3 000 copies of `unit` */
    const computedPaths = (unit: JsonPatch[]): number => {
      const batch: JsonPatch[] = []
      for (let i = 0; i < 3000; i++) { batch.push(...unit) }
      const message = enc.encode(batch).slice()
      const compute = vi.spyOn(NodeTable.prototype, "computePath")
      try {
        // replaying the same message on the same decoder: the ops leave the schema as it was
        const out = dec.decode(message)
        expect(out.slice(0, unit.length)).toStrictEqual(unit)
        return compute.mock.calls.length
      } finally {
        compute.mockRestore()
      }
    }
    // a global invalidation rebuilt the 498-level path (498 computed paths) after every shift: 1.5 million
    expect(computedPaths([{ op: "add", path: "/l/0", value: 0 }, { op: "replace", path: leaf, value: 1 }, { op: "remove", path: "/l/0" }])).toBeLessThan(10)
    expect(computedPaths([{ op: "replace", path: leaf, value: 1 }, { op: "replace", path: leaf, value: 2 }])).toBe(0)
  })

  test("nested arrays: an outer shift renames the inner paths, an inner shift only its own", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset([[{ a: 1 }, { a: 2 }], [{ a: 3 }, { a: 30 }], { m: [{ a: 4 }] }]))
    const check = (p: JsonPatch) => {
      expect(dec.decode(enc.encode(p))).toStrictEqual([p])
      compareSchema(enc, dec, p.path)
    }
    for (const p of [
      { op: "replace", path: "/1/0/a", value: 5 }, // caches /1/0
      { op: "replace", path: "/1/1/a", value: 50 }, // caches /1/1
      { op: "replace", path: "/2/m/0/a", value: 6 }, // caches /2/m/0
      { op: "remove", path: "/0" }, // the root array shifts: /1 -> /0, /2 -> /1
      { op: "replace", path: "/1/m/0/a", value: 7 },
      { op: "replace", path: "/0/1/a", value: 51 }, // recomputes /0 (the inner array) after /0/0 was cached
      { op: "replace", path: "/0/0/a", value: 8 },
      { op: "remove", path: "/0/1" },
      { op: "add", path: "/0/0", value: { a: 9 } }, // an inner shift: /0/0 -> /0/1
      { op: "replace", path: "/0/1/a", value: 10 },
      { op: "replace", path: "/1/m/0/a", value: 11 }, // not below the inner array: still cached
      { op: "add", path: "/1/m/0", value: { a: 12 } },
      { op: "replace", path: "/1/m/1/a", value: 13 },
      { op: "add", path: "/0", value: [] }, // the root shifts again
      { op: "replace", path: "/1/1/a", value: 14 },
      { op: "replace", path: "/2/m/1/a", value: 15 },
    ] as JsonPatch[]) { check(p) }
  })
})

describe("the path cache", () => {
  test("a path below many nested arrays is rebuilt in one walk after a shift: linear in the arrays on it", () => {
    // [[0, [0, [0, ...]]]]: every level of the leaf's path is an array; a middle insert in the top array renames it
    const DEPTH = MAX_DEPTH - 2
    let deep: unknown[] = [0]
    for (let i = 0; i < DEPTH - 2; i++) { deep = [0, deep] }
    const enc = new PatchEncoder({ maxKeys: 0 })
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset([deep]))
    const leaf = (top: number): string => "/" + top + "/1".repeat(DEPTH - 2) + "/0"
    const unit: JsonPatch[] = [{ op: "add", path: "/0", value: 0 }, { op: "replace", path: leaf(1), value: 1 }, { op: "remove", path: "/0" }]
    const batch: JsonPatch[] = []
    for (let i = 0; i < 200; i++) { batch.push(...unit) }
    const message = enc.encode(batch).slice()
    // work, not time: the checks of a cached path walk up the arrays on it, once per op (each level checked against
    // all the levels above it was quadratic: about DEPTH checks per op)
    const valid = vi.spyOn(NodeTable.prototype, "pathValid")
    try {
      const out = dec.decode(message)
      expect(out.slice(0, 3)).toStrictEqual(unit)
      expect(out.at(-2)).toStrictEqual(unit[1])
      expect(valid.mock.calls.length).toBeLessThanOrEqual(batch.length)
    } finally {
      valid.mockRestore()
    }
    compareSchema(enc, dec, "after the shifts")
  })

  test("a stale path is never taken when the shift clock reaches its Int32 limit", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ list: [{ a: 1 }, { a: 2 }, { a: 3 }] }))
    const t = internals(dec).nodes
    // a long-lived client: MAX_CLOCK - 1 middle shifts happened (the encoder counts them too, without a path cache)
    t.clock = MAX_CLOCK - 1
    internals(enc).nodes.clock = MAX_CLOCK - 1
    const run = (p: JsonPatch): void => { expect(dec.decode(enc.encode(p))).toStrictEqual([p]) }
    run({ op: "replace", path: "/list/2/a", value: 30 }) // caches /list/2
    run({ op: "add", path: "/list/0", value: 0 }) // clock MAX_CLOCK
    run({ op: "replace", path: "/list/3/a", value: 31 })
    run({ op: "remove", path: "/list/1" }) // the clock starts again
    expect(t.clock).toBe(1)
    run({ op: "replace", path: "/list/2/a", value: 32 })
    run({ op: "add", path: "/list/1", value: { a: 9 } })
    run({ op: "replace", path: "/list/3/a", value: 33 })
    compareSchema(enc, dec, "clock")
  })

  test("the path cache grows with the node table", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [{ a: 1 }] }))
    const run = (p: JsonPatch): void => { expect(dec.decode(enc.encode(p))).toStrictEqual([p]) }
    run({ op: "replace", path: "/l/0/a", value: 2 }) // creates the path cache
    // more nodes than the table's first capacity (64)
    run({ op: "add", path: "/m", value: Array.from({ length: 200 }, (_, i) => ({ i })) })
    run({ op: "add", path: "/m/0", value: { i: -1 } })
    run({ op: "replace", path: "/m/200/i", value: 7 })
    compareSchema(enc, dec, "grown")
  })

  test("a path check under a root array that never shifted ends (it looped forever when the root was not the end of the chain)", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset([[{}, {}], [{ a: 3 }]]))
    for (const p of [
      { op: "replace", path: "/1/0/a", value: 4 },
      { op: "add", path: "/0/0", value: {} }, // an inner array shifts: the cached /1/0 is checked up to the root
      { op: "replace", path: "/1/0/a", value: 5 },
    ] as JsonPatch[]) {
      expect(dec.decode(enc.encode(p))).toStrictEqual([p])
    }
  })

  test("the root ends every path check, also when its id held another node in an earlier session (a hostile snapshot)", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    // session 1: node 2 ({ a }) is below node 1, an array item: its path check would go on to node 1
    dec.decodeState(enc.reset([{ k: { a: 1 } }]))
    expect(dec.decode(enc.encode({ op: "replace", path: "/0/k/a", value: 2 }))).toStrictEqual([{ op: "replace", path: "/0/k/a", value: 2 }])
    // session 2, explicit ids: the root array is node 2, its items { a } node 1 and [{}] node 0 (+ node 3)
    // f0, flags 24 (8 | 16), body 6, trailer 10; body [{ a: 1 }, [{}]]; nextId 4, runs (2, 1) (1, 1) (0, 1) (3, 1); pool "a"
    expect(dec.decodeState(bytes("f0 18 06 0a b2 d1 04 01 b1 d0 04 04 04 01 03 01 03 01 04 01 61"))).toStrictEqual([{ a: 1 }, [{}]])
    const t = internals(dec).nodes
    expect(t.root).toBe(2)
    // checked first: with node 2's old chain entry, the check below would loop forever
    expect(t.pathElem[t.root]).toBe(-1)
    expect(dec.decode(bytes("20 01 05"))).toStrictEqual([{ op: "replace", path: "/0/a", value: 5 }])
    expect(dec.decode(bytes("00 00 09"))).toStrictEqual([{ op: "add", path: "/1/0", value: 9 }]) // a shift
    expect(dec.decode(bytes("20 01 06"))).toStrictEqual([{ op: "replace", path: "/0/a", value: 6 }])
  })

  test("a shift of an array above a deep chain rebuilds the path from the arrays on it, not from every level", () => {
    const DEPTH = MAX_DEPTH - 3
    let deep: object = { v: 0 }
    for (let i = 0; i < DEPTH - 3; i++) { deep = { c: deep } }
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [deep] }))
    const leaf = (i: number): string => "/l/" + i + "/c".repeat(DEPTH - 3) + "/v"
    /** paths the decoder computes while it decodes 3 000 copies of `unit` (each a call that builds one string) */
    const computedPaths = (unit: JsonPatch[]): number => {
      const batch: JsonPatch[] = []
      for (let i = 0; i < 3000; i++) { batch.push(...unit) }
      const message = enc.encode(batch).slice()
      const compute = vi.spyOn(NodeTable.prototype, "computePath")
      try {
        const out = dec.decode(message)
        expect(out.slice(0, unit.length)).toStrictEqual(unit)
        return compute.mock.calls.length
      } finally {
        compute.mockRestore()
      }
    }
    // after every shift the leaf's path is rebuilt from the array's path and its suffix: one computed path (rebuilding
    // it level by level computed 497)
    expect(computedPaths([{ op: "add", path: "/l/0", value: 0 }, { op: "replace", path: leaf(1), value: 1 }, { op: "remove", path: "/l/0" }])).toBeLessThanOrEqual(3000 + 10)
    expect(computedPaths([{ op: "replace", path: leaf(0), value: 1 }, { op: "replace", path: leaf(0), value: 2 }])).toBeLessThanOrEqual(1)
  })
})

describe("map values that are undefined are absent, as in JSON", () => {
  test("a snapshot reads a schema key named __proto__ as an own property of the state, never as its prototype", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: {} }))
    // the key is in the schema, absent (undefined)
    expect(dec.decode(enc.encode({ op: "add", path: "/m/__proto__", value: undefined }))).toStrictEqual([{ op: "add", path: "/m/__proto__", value: undefined }])
    expect(new PatchDecoder().decodeState(enc.snapshot({ m: {} }))).toStrictEqual({ m: {} })
    errorOf(() => enc.snapshot(JSON.parse('{ "m": { "__proto__": 1 } }')), "OUT_OF_SYNC")
    dec.decode(enc.encode({ op: "add", path: "/m/__proto__", value: 2 }))
    const back = new PatchDecoder().decodeState<{ m: object }>(enc.snapshot(JSON.parse('{ "m": { "__proto__": 2 } }')))
    expect(Object.getOwnPropertyDescriptor(back.m, "__proto__")!.value).toBe(2)
    errorOf(() => enc.snapshot({ m: {} }), "OUT_OF_SYNC")
  })

  test.each([
    ["an own data property", (): object => Object.defineProperty({}, "__proto__", { value: { x: 1 }, enumerable: true, configurable: true, writable: true })],
    ["an own accessor", (): object => Object.defineProperty({}, "__proto__", { get: () => ({ x: 1 }), enumerable: true, configurable: true })],
    ["an inherited enumerable property", (): object => Object.create(Object.defineProperty(Object.create(null), "__proto__", { value: { x: 1 }, enumerable: true }))],
  ])("a snapshot reads a map key __proto__ as reset reads it, as for…in lists it: %s", (_name, make) => {
    const enc = new PatchEncoder()
    const state = { m: make() }
    const reset = new PatchDecoder().decodeState<{ m: object }>(enc.reset(state))
    expect(Object.getOwnPropertyDescriptor(reset.m, "__proto__")!.value).toStrictEqual({ x: 1 })
    expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual(reset)
    // a non-enumerable one is not listed: the schema key is then absent in the state
    errorOf(() => enc.snapshot({ m: Object.defineProperty({}, "__proto__", { value: { x: 1 }, configurable: true }) }), "OUT_OF_SYNC")
  })

  test("replace and remove of an undefined map value are BAD_PATH; every patch applies with fast-json-patch validation", async () => {
    const { applyPatch } = await import("fast-json-patch")
    const enc = new PatchEncoder({ types: { T: ["k", "z"] } })
    const dec = new PatchDecoder()
    const doc = dec.decodeState<any>(enc.reset({ m: { k: undefined, other: 1 }, t: { k: undefined, z: 1 } }))
    expect(doc).toStrictEqual({ m: { other: 1 }, t: { z: 1 } })
    errorOf(() => enc.encode({ op: "replace", path: "/m/k", value: 2 }), "BAD_PATH")
    errorOf(() => enc.encode({ op: "remove", path: "/m/k" }), "BAD_PATH")
    errorOf(() => enc.encode({ op: "replace", path: "/t/k", value: 2 }), "BAD_PATH")
    for (const p of [
      { op: "add", path: "/m/k", value: 2 },
      { op: "replace", path: "/m/k", value: 3 },
      { op: "remove", path: "/m/k" },
      { op: "add", path: "/t/k", value: 4 },
    ] as JsonPatch[]) {
      const decoded = dec.decode(enc.encode(p))
      applyPatch(doc, decoded, true)
    }
    expect(doc).toStrictEqual({ m: { other: 1 }, t: { z: 1, k: 4 } })
  })
})

describe("patches as JSON Patch operations", () => {
  test("decoded patches are fast-json-patch operations", async () => {
    const { applyPatch } = await import("fast-json-patch")
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    const doc = dec.decodeState<{ a: number[] }>(enc.reset({ a: [1] }))
    const patches: JsonPatch[] = dec.decode(enc.encode([{ op: "add", path: "/a/-", value: 2 }, { op: "replace", path: "/a/0", value: 0, oldValue: 1 }]))
    applyPatch(doc, patches)
    expect(doc).toStrictEqual({ a: [0, 2] })
  })
})

describe("a patch object is read once", () => {
  test("every field of a patch (a Proxy or getters) is read once: what is encoded is what is applied", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { a: 1 } }))
    const reads: Record<string, number> = {}
    const answers: Record<string, unknown[]> = { op: ["add", "replace"], path: ["/m/a", "/m/b"], value: [2, 3], oldValue: [7, 8] }
    const patch = new Proxy({}, {
      get (_, key: string) {
        reads[key] = (reads[key] ?? 0) + 1
        return answers[key]![Math.min(reads[key]! - 1, 1)]
      },
    }) as JsonPatch
    expect(dec.decode(enc.encode(patch))).toStrictEqual([{ op: "add", path: "/m/a", value: 2 }])
    expect(reads).toStrictEqual({ op: 1, path: 1, value: 1 })
    compareSchema(enc, dec, "after the proxy patch")
    const replace = new Proxy({}, {
      get (_, key: string) {
        reads[key] = (reads[key] ?? 0) + 1
        return key === "op" ? "replace" : answers[key]![0]
      },
    }) as JsonPatch
    for (const k of Object.keys(reads)) { delete reads[k] }
    expect(dec.decode(enc.encode(replace))).toStrictEqual([{ op: "replace", path: "/m/a", value: 2, oldValue: 7 }])
    expect(reads).toStrictEqual({ op: 1, path: 1, value: 1, oldValue: 1 })
  })

  /** a patch whose fields answer `first` on their first read and `again` on any later one, counting the reads */
  const counted = (first: Record<string, unknown>, again: Record<string, unknown>): [JsonPatch, Record<string, number>] => {
    const reads: Record<string, number> = {}
    const patch = new Proxy({}, {
      get (_, key: string) {
        reads[key] = (reads[key] ?? 0) + 1
        return reads[key] === 1 ? first[key] : again[key]
      },
    }) as JsonPatch
    return [patch, reads]
  }

  test("an add of a new map key reads op, path and value once (the value is the one its key slot is created for)", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { a: 1 } }))
    const [patch, reads] = counted({ op: "add", path: "/m/new", value: { x: 1 } }, { op: "add", path: "/m/new", value: [9, 9] })
    expect(dec.decode(enc.encode(patch))).toStrictEqual([{ op: "add", path: "/m/new", value: { x: 1 } }])
    expect(reads).toStrictEqual({ op: 1, path: 1, value: 1 })
    compareSchema(enc, dec, "after the new key")
  })

  test("a remove reads op, path and oldValue once, and never value", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { a: 1, b: 2 }, l: [1, 2] }))
    for (const path of ["/m/a", "/l/0"]) {
      const [patch, reads] = counted({ op: "remove", path, value: 5, oldValue: 1 }, { op: "remove", path: "/m/b", value: 6, oldValue: 2 })
      expect(dec.decode(enc.encode(patch))).toStrictEqual([{ op: "remove", path, oldValue: 1 }])
      expect(reads).toStrictEqual({ op: 1, path: 1, oldValue: 1 })
    }
    compareSchema(enc, dec, "after the removes")
  })
})

describe("map slots are created by the first key", () => {
  test("empty maps share one empty slot table; adding a key gives a map its own", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: {}, b: {}, c: [{}] }))
    for (const codec of [enc, dec]) {
      const maps = internals(codec).nodes.maps
      expect(maps[1]).toBe(maps[2])
      expect(maps[1]).toBe(maps[4])
    }
    expect(dec.decode(enc.encode({ op: "add", path: "/a/k", value: 1 }))).toStrictEqual([{ op: "add", path: "/a/k", value: 1 }])
    for (const codec of [enc, dec]) {
      const maps = internals(codec).nodes.maps
      expect(maps[1]).not.toBe(maps[2])
      expect(maps[2].keys).toStrictEqual([])
    }
    expect(new PatchDecoder().decodeState(enc.snapshot({ a: { k: 1 }, b: {}, c: [{}] }))).toStrictEqual({ a: { k: 1 }, b: {}, c: [{}] })
    compareSchema(enc, dec, "maps")
  })
})
