import { describe, test, expect } from "vite-plus/test"

import { PatchEncoder, PatchDecoder, PatchPack } from "../src/index"
import { cachedFunctions } from "../src/codegen"
import { COMPILE_AFTER, MAX_CACHED } from "../src/limits"
import { bytes } from "./helpers"

const MALFORMED = "malformed message"

describe.each([true, false])("codegen: %s", (codegen) => {
  const state = (h: string) => new PatchDecoder({ codegen }).decodeState(bytes(h))

  describe("hand-made snapshots", () => {
    test("key table section", () => {
      // f0, flags 4, K=1, runs [(0, 1)], "a"; body: map of 1 slot, ref to key 0, value 0
      expect(state("f0 04 01 01 00 01 8161 d1 01 00")).toStrictEqual({ a: 0 })
      expect(() => state("f0 04 01 01 01 01 8161 d1 01 00")).toThrow(MALFORMED) // run starts below 0
      expect(() => state("f0 04 01 01 00 02 8161 8162 d1 01 00")).toThrow(MALFORMED) // more ids than K
      expect(() => state("f0 04 02 01 00 01 8161 8162 d1 01 00")).toThrow(MALFORMED) // fewer ids than K
      expect(() => state("f0 04 01 01 00 01 8161 d0")).toThrow(MALFORMED) // entry without a slot
      expect(() => state("f0 02 02 8161")).toThrow(MALFORMED) // declared strings cut short
    })

    test("explicit node ids", () => {
      // f0, flags 8, body length 2: [ {} ]; trailer: nextId 5, runs [(3, 2)]
      expect(state("f0 08 02 b1d0 05 01 06 02")).toStrictEqual([{}])
      expect(() => state("f0 08 02 b1d0 04 01 06 02")).toThrow(MALFORMED) // ids beyond nextId
      expect(() => state("f0 08 02 b1d0 06 01 06 03")).toThrow(MALFORMED) // ids left over
      expect(() => state("f0 08 02 b1d0 05 01 06 01")).toThrow(MALFORMED) // too few ids
      expect(() => state("f0 08 02 b1d0 05 02 06 00 00 02")).toThrow(MALFORMED) // empty run
      expect(() => state("f0 08 02 b1d0 05 02 06 01 01 01")).toThrow(MALFORMED) // id used twice
      // body length 3: [ {}, 0 ]: the ids of the runs within nextId and the body's bytes, one run more than its nodes
      expect(state("f0 08 03 b2d000 07 01 06 02")).toStrictEqual([{}, 0])
      expect(() => state("f0 08 03 b2d000 07 02 06 02 02 01")).toThrow(MALFORMED) // a run left over
      expect(() => state("f0 08 09 b1d0")).toThrow(MALFORMED) // body beyond the end
      expect(() => state("f0 08 03 b1d000 05 01 06 02")).toThrow("Cannot decode state: 1 trailing byte")
      expect(() => state("f0 18 02 05 b1d0 05 01 06 02 00")).toThrow(MALFORMED) // trailer length mismatch
    })

    test("string pool", () => {
      expect(state("f0 10 01 81 41")).toBe("A")
      expect(() => state("f0 10 01 80 41")).toThrow(MALFORMED) // pool not consumed
    })

    test("type tables: reused when equal, replaced when different", () => {
      const dec = new PatchDecoder({ codegen })
      const a = new PatchEncoder({ codegen, types: { T: ["a", "b"] } }).reset({ a: 1, b: 2 })
      const b = new PatchEncoder({ codegen, types: { T: ["a", "c"] } }).reset({ a: 1, c: 2 })
      expect(dec.decodeState(a)).toStrictEqual({ a: 1, b: 2 })
      expect(dec.decodeState(a)).toStrictEqual({ a: 1, b: 2 })
      expect(dec.decodeState(b)).toStrictEqual({ a: 1, c: 2 })
      expect(dec.decodeState(new PatchEncoder({ codegen, types: { T: ["a"] } }).reset({ a: 1 }))).toStrictEqual({ a: 1 })
    })
  })

  describe("hand-made patches", () => {
    // state { m: { a: 1 }, l: [1] }: root map 0, m = node 1 (map), l = node 2 (array); keys m=0, a=1, l=2
    const client = () => {
      const dec = new PatchDecoder({ codegen })
      dec.decodeState(new PatchEncoder({ codegen }).reset({ m: { a: 1 }, l: [1] }))
      return dec
    }
    const patch = (h: string) => client().decode(bytes(h))

    test("valid ops", () => {
      expect(patch("60 01 04 62 05")).toStrictEqual([{ op: "add", path: "/m/b", value: 5 }])
      expect(patch("20 02 07")).toStrictEqual([{ op: "replace", path: "/l/0", value: 7 }])
    })

    test("invalid ops", () => {
      expect(() => patch("61 01 04 62 05")).toThrow(MALFORMED) // new key with an index
      expect(() => patch("60 01 00 05")).toThrow(MALFORMED) // new key token 0
      expect(() => patch("60 01 04 62 d1 00")).toThrow(MALFORMED) // hole in a patch value
      expect(() => patch("80 02 07")).toThrow(MALFORMED) // oldValue missing
      expect(() => patch("20 02")).toThrow(MALFORMED) // value missing
      expect(() => patch("50 07")).toThrow("Cannot decode patch: malformed message (at byte 1)") // SAME_PARENT on the first op
    })

    test("a hole token (0) in a value map or an oldValue map is MALFORMED (holes are for snapshots)", () => {
      expect(() => patch("a0 01 d1 00 01")).toThrow(MALFORMED) // remove /m/a with oldValue { <hole> }
      expect(() => patch("a0 01 d2 02 61 01 00 02")).toThrow(MALFORMED) // the hole after a key
      expect(() => new PatchDecoder({ codegen }).decodeValue(bytes("d1 00 01"))).toThrow(MALFORMED)
      expect(() => new PatchDecoder({ codegen }).decodeValue(bytes("d2 04 61 01 00 02"))).toThrow(MALFORMED)
      expect(patch("a0 01 d1 04 61 01")).toStrictEqual([{ op: "remove", path: "/m/a", oldValue: { a: 1 } }])
    })

    // valid ops of an encoder whose schema differs: this client missed a message
    test("ops whose target is not in this schema are out of sync", () => {
      expect(() => patch("60 02 04 62 05")).toThrow("the target in node 2 does not exist") // new key on an array
      expect(() => patch("25 02 07")).toThrow("the target in node 2 does not exist") // index out of range
      expect(() => patch("a0 01 d1 0b 00")).toThrow("Cannot decode patch: unknown key 5") // oldValue with a dead key
      expect(() => patch("60 01 0b 05")).toThrow("Cannot decode patch: unknown key 5") // new slot with a dead key
    })

    test("decodePatch takes exactly one op", () => {
      const server = new PatchPack()
      server.encodeState({ a: 1 })
      const pp = new PatchPack()
      pp.decodeState(server.encodeState({ a: 1 }))
      const enc = new PatchEncoder({ codegen })
      enc.reset({ a: 1 })
      expect(() => pp.decodePatch(enc.encode([{ op: "replace", path: "/a", value: 2 }, { op: "replace", path: "/a", value: 3 }])))
        .toThrow("Cannot decode patch: 2 trailing bytes")
    })
  })

  describe("snapshot verify paths", () => {
    test("class instances, dates and objects without prototype", () => {
      class P { public x = 1 }
      const enc = new PatchEncoder({ codegen, types: { P } })
      const s: any = { p: new P(), q: new P(), d: new Date(1), n: Object.assign(Object.create(null), { k: 1 }), l: [{}] }
      enc.reset(s)
      expect(new PatchDecoder({ codegen }).decodeState(enc.snapshot(s))).toStrictEqual({ p: { x: 1 }, q: { x: 1 }, d: new Date(1), n: { k: 1 }, l: [{}] })
      const dates = new PatchEncoder({ codegen })
      dates.reset({ d: new Date(1), b: new Uint8Array(1) })
      expect(new PatchDecoder({ codegen }).decodeState(dates.snapshot({ d: new Date(2), b: new Uint8Array(2) }))).toStrictEqual({ d: new Date(2), b: new Uint8Array(2) })
      expect(() => enc.snapshot({ ...s, p: new Date(1) })).toThrow("Cannot encode snapshot: the state differs from the schema on path /p")
      expect(() => enc.snapshot({ ...s, l: [1] })).toThrow("Cannot encode snapshot: the state differs from the schema on path /l/0")
    })

    test("map compaction without child nodes", () => {
      const enc = new PatchEncoder({ codegen })
      const dec = new PatchDecoder({ codegen })
      dec.decodeState(enc.reset({ m: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["k" + i, i])) }))
      for (let i = 0; i < 25; i++) { dec.decode(enc.encode({ op: "remove", path: `/m/k${i}` })) }
      expect(dec.stats).toStrictEqual(enc.stats)
      expect(new PatchDecoder({ codegen }).decodeState(enc.snapshot({ m: Object.fromEntries(Array.from({ length: 15 }, (_, i) => ["k" + (25 + i), 25 + i])) })))
        .toStrictEqual({ m: Object.fromEntries(Array.from({ length: 15 }, (_, i) => ["k" + (25 + i), 25 + i])) })
    })

    test("the generated-code cache is bounded", () => {
      for (let i = 0; i < 1100; i++) {
        const enc = new PatchEncoder({ codegen, types: { T: ["q" + i] } })
        const value = Array.from({ length: COMPILE_AFTER + 1 }, () => ({ ["q" + i]: i }))
        expect(new PatchDecoder({ codegen }).decodeState(enc.reset(value))).toStrictEqual(value)
      }
      // codegen on: 2 functions per type (create and decode), more than the cache takes
      expect(cachedFunctions()).toBeLessThanOrEqual(MAX_CACHED)
      if (codegen) { expect(cachedFunctions()).toBe(MAX_CACHED) }
    })
  })
})
