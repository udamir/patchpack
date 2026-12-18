// Boundaries and rules that random tests rarely hit exactly: each test pins one rule of docs/spec.md or of the API.

import { describe, test, expect } from "vite-plus/test"

import { PatchEncoder, PatchDecoder, decodeValue, encodeValue } from "../src/index"
import { bytes, hex, compareSchema, keysOf, liveKeys, nodesOf, expectSameStats } from "./helpers"

const h = (s: string): string => s.replace(/\s/g, "")
const code = (c: string) => expect.objectContaining({ code: c })

/** the flags varint of a snapshot */
const flagsOf = (snapshot: Uint8Array): number => snapshot[1] < 0x80 ? snapshot[1] : (snapshot[1] & 0x7f) | snapshot[2] << 7

describe("decoder: replace and remove need an existing array item", () => {
  // { l: [1] }: root map 0, l = node 1 (array of 1)
  const client = () => {
    const dec = new PatchDecoder()
    dec.decodeState(new PatchEncoder().reset({ l: [1] }))
    return dec
  }

  // the encoder writes these ops only for a longer array: this client missed a message
  test("index == length: add appends, replace and remove are out of sync", () => {
    expect(client().decode(bytes("01 01 07"))).toStrictEqual([{ op: "add", path: "/l/1", value: 7 }])
    expect(() => client().decode(bytes("21 01 07"))).toThrow(code("OUT_OF_SYNC")) // replace /l/1
    expect(() => client().decode(bytes("41 01"))).toThrow(code("OUT_OF_SYNC")) // remove /l/1
    expect(() => client().decode(bytes("81 01 07 01"))).toThrow(code("OUT_OF_SYNC")) // replace /l/1 + oldValue
    expect(() => client().decode(bytes("a1 01 01"))).toThrow(code("OUT_OF_SYNC")) // remove /l/1 + oldValue
    expect(() => client().decode(bytes("02 01 07"))).toThrow(code("OUT_OF_SYNC")) // add beyond the length
    expect(client().decode(bytes("20 01 07"))).toStrictEqual([{ op: "replace", path: "/l/0", value: 7 }])
  })

  test("a hole token in a patch value is malformed", () => {
    expect(() => client().decode(bytes("60 00 04 62 d1 00"))).toThrow(code("MALFORMED"))
  })
})

describe("maxArrayLength: exactly max is accepted, max + 1 is not", () => {
  const options = { maxArrayLength: 3 }

  test("reset and snapshot", () => {
    const enc = new PatchEncoder(options)
    const dec = new PatchDecoder()
    expect(dec.decodeState(enc.reset({ l: [1, 2, 3] }))).toStrictEqual({ l: [1, 2, 3] })
    expect(new PatchDecoder().decodeState(enc.snapshot({ l: [1, 2, 3] }))).toStrictEqual({ l: [1, 2, 3] })
    expect(() => new PatchEncoder(options).reset({ l: [1, 2, 3, 4] })).toThrow(code("LIMIT"))
    expect(() => new PatchEncoder(options).reset([[], [1, 2, 3, 4]])).toThrow(code("LIMIT"))
  })

  test("growth by add", () => {
    const enc = new PatchEncoder(options)
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [1, 2] }))
    expect(dec.decode(enc.encode({ op: "add", path: "/l/-", value: 3 }))).toStrictEqual([{ op: "add", path: "/l/2", value: 3 }])
    expect(() => enc.encode({ op: "add", path: "/l/0", value: 0 })).toThrow(code("LIMIT"))
    expect(() => enc.encode({ op: "add", path: "/l/-", value: 4 })).toThrow(code("LIMIT"))
    // the failed add changed nothing: the encoder still works and the schemas match
    expect(dec.decode(enc.encode({ op: "replace", path: "/l/2", value: 4 }))).toStrictEqual([{ op: "replace", path: "/l/2", value: 4 }])
    compareSchema(enc, dec, "after LIMIT")
    // a value with an array of max + 1 items
    expect(() => enc.encode({ op: "add", path: "/x", value: [1, 2, 3, 4] })).toThrow(code("LIMIT"))
  })

  test("detached values (oldValue, encodeValue)", () => {
    const enc = new PatchEncoder(options)
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: 1 }))
    expect(dec.decode(enc.encode({ op: "replace", path: "/a", value: 2, oldValue: [1, 2, 3] })))
      .toStrictEqual([{ op: "replace", path: "/a", value: 2, oldValue: [1, 2, 3] }])
    expect(hex(enc.encodeValue([1, 2, 3]))).toBe("b3010203")
    expect(() => enc.encodeValue([1, 2, 3, 4])).toThrow(code("LIMIT"))
    // the replace was applied before its oldValue failed: the encoder is poisoned, its values are self-contained
    expect(() => enc.encode({ op: "replace", path: "/a", value: 2, oldValue: [1, 2, 3, 4] })).toThrow(code("LIMIT"))
    expect(() => enc.encode({ op: "replace", path: "/a", value: 3 })).toThrow(code("POISONED"))
    expect(hex(enc.encodeValue([1]))).toBe("b101")
  })
})

describe("generated verify (snapshot) checks every typed prop against the schema", () => {
  const TYPES = { P: ["x", "y"] }
  // ten P objects: the type is compiled after COMPILE_AFTER (8) uses, so the last ones run generated code
  const items = () => Array.from({ length: 10 }, (_, i) => ({ x: { a: i }, y: i }))

  test.each([true, false])("codegen %s: a node in the schema, a primitive in the state", (codegen) => {
    const enc = new PatchEncoder({ types: TYPES, codegen })
    enc.reset({ items: items() })
    for (let i = 0; i < 3; i++) { enc.snapshot({ items: items() }) } // warm up: verify is generated now
    for (const x of ["str", 5, null, true]) {
      const state = { items: items() }
      ;(state.items[9] as any).x = x
      expect(() => enc.snapshot(state)).toThrow("Cannot encode snapshot: the state differs from the schema on path /items/9/x")
    }
    // an absent prop (undefined) must be absent in the state, and the other way round
    const absent = new PatchEncoder({ types: TYPES, codegen })
    const list = () => Array.from({ length: 10 }, (_, i) => i === 9 ? { x: 1 } : { x: i, y: i })
    absent.reset(list())
    for (let i = 0; i < 3; i++) { absent.snapshot(list()) }
    for (const y of ["str", 5, null, {}, []]) {
      const state: any[] = list()
      state[9].y = y
      expect(() => absent.snapshot(state)).toThrow("Cannot encode snapshot: the state differs from the schema on path /9/y")
    }
    const present: any[] = list()
    delete present[8].y
    expect(() => absent.snapshot(present)).toThrow("Cannot encode snapshot: the state differs from the schema on path /8/y")
    expect(new PatchDecoder({ codegen }).decodeState(absent.snapshot(list()))).toStrictEqual(list())
  })

  test("generated decode leaves absent props out", () => {
    const enc = new PatchEncoder({ types: TYPES })
    const state = Array.from({ length: 12 }, (_, i) => i % 2 ? { x: i } : { y: i })
    const dec = new PatchDecoder({ codegen: true })
    for (let i = 0; i < 3; i++) { expect(dec.decodeState(enc.snapshot(state))).toStrictEqual(state) }
    compareSchema(enc, dec, "absent props")
  })
})

describe("key table", () => {
  test("literal keys of a late-join snapshot body do not enter the decoder's key table", () => {
    // maxKeys 1: "a" takes the only entry, "b" stays literal; removing "a" frees the entry
    const enc = new PatchEncoder({ maxKeys: 1 })
    const first = new PatchDecoder()
    first.decodeState(enc.reset({ a: 1, b: 2 }))
    first.decode(enc.encode({ op: "remove", path: "/a" }))
    expect(keysOf(enc).count).toBe(0)
    // f0, flags 48 (16 | 32; the table is empty: no flag 4), body length 4, maxKeys 1; body: map of 2 slots: a hole,
    // a literal of 1 unit (token 4), 2; pool "b"
    const snapshot = enc.snapshot({ b: 2 })
    expect(hex(snapshot)).toBe(h("f0 30 04 01 d2 00 04 02 62"))
    const late = new PatchDecoder()
    expect(late.decodeState(snapshot)).toStrictEqual({ b: 2 })
    expect(keysOf(late).count).toBe(0)
    compareSchema(enc, late, "late join")
    // the next new key takes the free entry on every side
    const msg = enc.encode({ op: "add", path: "/c", value: 3 })
    expect(hex(msg)).toBe(h("60 00 04 63 03"))
    for (const dec of [first, late]) {
      expect(dec.decode(msg)).toStrictEqual([{ op: "add", path: "/c", value: 3 }])
      expect(liveKeys(keysOf(dec))).toBe('0:"c":1')
      compareSchema(enc, dec, "after add")
    }
  })

  test("maxKeys bounds the table; a freed entry is reused lowest-first", () => {
    const enc = new PatchEncoder({ maxKeys: 2 })
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: 1, b: 2, c: 3 }))
    expect(liveKeys(keysOf(dec))).toBe('0:"a":1 1:"b":1')
    dec.decode(enc.encode([{ op: "remove", path: "/a" }, { op: "add", path: "/d", value: 4 }]))
    expect(liveKeys(keysOf(dec))).toBe('0:"d":1 1:"b":1')
    compareSchema(enc, dec, "reuse")
  })
})

describe("undefined values", () => {
  test("a detached map (oldValue, decodeValue) drops them; arrays keep them", () => {
    expect(decodeValue(bytes("d2 0461 c1 0462 01"))).toStrictEqual({ b: 1 })
    expect(decodeValue(encodeValue({ a: undefined, l: [undefined] }))).toStrictEqual({ l: [undefined] })
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: 1 }))
    const msg = enc.encode({ op: "replace", path: "/a", value: 2, oldValue: { x: undefined, y: 1, z: { w: undefined } } })
    expect(dec.decode(msg)).toStrictEqual([{ op: "replace", path: "/a", value: 2, oldValue: { y: 1, z: {} } }])
  })

  test("a map value in node mode drops them and keeps the slot, absent as in JSON", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    expect(dec.decodeState(enc.reset({ m: { a: undefined, b: 1 } }))).toStrictEqual({ m: { b: 1 } })
    expect(dec.decode(enc.encode({ op: "add", path: "/n", value: { a: undefined, b: 1 } })))
      .toStrictEqual([{ op: "add", path: "/n", value: { b: 1 } }])
    expect(nodesOf(dec).maps[2]!.keys).toStrictEqual(["a", "b"])
    compareSchema(enc, dec, "undefined map values")
    // the slot exists but its value is absent: replace and remove need a present one, add sets it
    expect(() => enc.encode({ op: "replace", path: "/n/a", value: 5 })).toThrow(code("BAD_PATH"))
    expect(() => enc.encode({ op: "remove", path: "/m/a" })).toThrow(code("BAD_PATH"))
    expect(dec.decode(enc.encode({ op: "add", path: "/n/a", value: 5 }))).toStrictEqual([{ op: "add", path: "/n/a", value: 5 }])
    expect(dec.decode(enc.encode({ op: "replace", path: "/n/a", value: 6 }))).toStrictEqual([{ op: "replace", path: "/n/a", value: 6 }])
    // a new key with an undefined value, and a value replaced by undefined, are absent too
    expect(dec.decode(enc.encode([{ op: "add", path: "/n/c", value: undefined }, { op: "replace", path: "/n/b", value: undefined }])))
      .toStrictEqual([{ op: "add", path: "/n/c", value: undefined }, { op: "replace", path: "/n/b", value: undefined }])
    expect(() => enc.encode({ op: "remove", path: "/n/c" })).toThrow(code("BAD_PATH"))
    expect(() => enc.encode({ op: "remove", path: "/n/b" })).toThrow(code("BAD_PATH"))
    compareSchema(enc, dec, "absent map values")
    // a late joiner agrees, and a snapshot checks that absent values stay undefined
    const late = new PatchDecoder()
    expect(late.decodeState(enc.snapshot({ m: { b: 1 }, n: { a: 6 } }))).toStrictEqual({ m: { b: 1 }, n: { a: 6 } })
    compareSchema(enc, late, "late join with absent map values")
    expect(() => enc.snapshot({ m: { a: 1, b: 1 }, n: { a: 6 } })).toThrow(code("OUT_OF_SYNC"))
    // the client refuses replace / remove of an absent value (a missed message)
    expect(() => late.decode(bytes("42 02"))).toThrow(code("OUT_OF_SYNC")) // remove slot 2 (c) of n (node 2)
  })
})

describe("snapshot flags are set only when needed", () => {
  test("flag 16 only with pooled strings or keys", () => {
    expect(flagsOf(new PatchEncoder().reset([1, [2], {}]))).toBe(0)
    expect(flagsOf(new PatchEncoder({ strings: ["on"] }).reset(["on"])) & 16).toBe(0)
    expect(flagsOf(new PatchEncoder().reset(["x"]))).toBe(16)
  })

  test("flag 2 only with types", () => {
    const enc = new PatchEncoder({ strings: ["on"] })
    expect(flagsOf(enc.reset(["on"]))).toBe(2)
    expect(flagsOf(enc.snapshot(["on"], { types: false }))).toBe(128)
    expect(flagsOf(enc.reset(["on"], { types: false }))).toBe(128)
  })

  test("no flag 8 when the ids are 0..live - 1, also when the encoder's nextId is larger (free ids at the end)", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: [], b: [] }))
    dec.decode(enc.encode({ op: "remove", path: "/b" }))
    // f0, flags 4, key table: K = 1, R = 1, (0, 1), "a"; body: map of 2: entry 0 [], hole
    const snapshot = enc.snapshot({ a: [] })
    expect(hex(snapshot)).toBe(h("f0 04 01 01 00 01 8161 d2 01 b0 00"))
    const late = new PatchDecoder()
    expect(late.decodeState(snapshot)).toStrictEqual({ a: [] })
    compareSchema(enc, late, "free id at the end")
    expectSameStats(late, enc)
    expect([nodesOf(enc).nextId, nodesOf(late).nextId]).toStrictEqual([3, 2])
    // both allocate id 2 next
    const m = enc.encode({ op: "add", path: "/c", value: [] })
    expect(late.decode(m)).toStrictEqual([{ op: "add", path: "/c", value: [] }])
    compareSchema(enc, late, "free id at the end reused")
  })

  test("flag 8 sends the highest live id + 1, not the encoder's nextId", () => {
    const enc = new PatchEncoder()
    enc.reset({ a: [], b: [], c: [] })
    enc.encode([{ op: "remove", path: "/a" }, { op: "remove", path: "/c" }])
    // f0, flags 12, body length 5; key table: K = 1, R = 1, (1, 1), "b"; body: map of 3: hole, entry 1 [], hole;
    // trailer: nextId 3 (not 4), R = 2, (0, 1), (2, 1)
    const snapshot = enc.snapshot({ b: [] })
    expect(hex(snapshot)).toBe(h("f0 0c 05 01 01 01 01 8162 d3 00 03 b0 00 03 02 00 01 02 01"))
    const late = new PatchDecoder()
    late.decodeState(snapshot)
    compareSchema(enc, late, "holes below the highest live id")
    expect([nodesOf(enc).nextId, nodesOf(late).nextId]).toStrictEqual([4, 3])
  })
})

describe("map compaction: at least 16 holes that are more than half of the slots", () => {
  test("15 holes of 29 slots stay, the 16th compacts", () => {
    const keys = Array.from({ length: 29 }, (_, i) => "k" + i)
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: Object.fromEntries(keys.map((k, i) => [k, i])) }))
    for (let i = 0; i < 15; i++) { dec.decode(enc.encode({ op: "remove", path: "/m/k" + i })) }
    // k28 is still slot 28: escaped index 13
    const before = enc.encode({ op: "replace", path: "/m/k28", value: 1 })
    expect(hex(before)).toBe(h("2f 01 0d 01"))
    dec.decode(before)
    expect(nodesOf(dec).maps[1]!.holes).toBe(15)
    dec.decode(enc.encode({ op: "remove", path: "/m/k15" }))
    expect(nodesOf(dec).maps[1]!.holes).toBe(0)
    // compacted: k16..k28 are slots 0..12
    const after = enc.encode({ op: "replace", path: "/m/k28", value: 2 })
    expect(hex(after)).toBe(h("2c 01 02"))
    expect(dec.decode(after)).toStrictEqual([{ op: "replace", path: "/m/k28", value: 2 }])
    compareSchema(enc, dec, "compacted")
  })
})

describe("decoder paths after array positions shift", () => {
  test("a cached path is recomputed after a middle remove or insert", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [[1], [2], [3]] }))
    const run = (patch: Parameters<PatchEncoder["encode"]>[0]) => dec.decode(enc.encode(patch))
    expect(run({ op: "replace", path: "/l/2/0", value: 4 })).toStrictEqual([{ op: "replace", path: "/l/2/0", value: 4 }])
    expect(run({ op: "remove", path: "/l/0" })).toStrictEqual([{ op: "remove", path: "/l/0" }])
    expect(run({ op: "replace", path: "/l/1/0", value: 5 })).toStrictEqual([{ op: "replace", path: "/l/1/0", value: 5 }])
    expect(run({ op: "add", path: "/l/0", value: [] })).toStrictEqual([{ op: "add", path: "/l/0", value: [] }])
    expect(run({ op: "replace", path: "/l/2/0", value: 6 })).toStrictEqual([{ op: "replace", path: "/l/2/0", value: 6 }])
    compareSchema(enc, dec, "paths")
  })
})
