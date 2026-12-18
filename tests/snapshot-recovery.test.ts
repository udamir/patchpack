import { describe, test, expect } from "vite-plus/test"

import { PatchEncoder, PatchDecoder, encodeValue, type JsonPatch } from "../src/index"
import { freeIdAllowance } from "../src/codec/tags"
import { fingerprint } from "../src/schema/declarations"
import { bytes, hex, varint, errorOf, compareSchema, expectQuick, internals } from "./helpers"

// Snapshots: hostile sections, failures part-way, and what a failed snapshot leaves behind.
// Regression tests, named by the behaviour they pin.

const h = (s: string): string => s.replace(/\s/g, "")

describe("hostile node id trailer", () => {
  test("a huge nextId is rejected before anything is reserved", () => {
    for (const n of [3e7, 2 ** 31]) {
      // flags 8, body length 1: {}; trailer: nextId, runs [(0, 1)]
      const dec = new PatchDecoder()
      expectQuick(() => errorOf(() => dec.decodeState(bytes(`f0 08 01 d0 ${varint(n)} 01 00 01`)), "MALFORMED"))
      expect(internals(dec).nodes.kind.length).toBeLessThan(1000)
    }
    // within the allowance: fine
    expect(new PatchDecoder().decodeState(bytes(`f0 08 01 d0 ${varint(1000)} 01 00 01`))).toStrictEqual({})
  })

  test("runs claiming more nodes than the body has bytes are rejected", () => {
    errorOf(() => new PatchDecoder().decodeState(bytes(`f0 08 01 d0 ${varint(2 ** 30)} 01 00 ${varint(2 ** 30)}`)), "MALFORMED")
  })

  test("the encoder refuses a snapshot that a decoder would reject, until reset", () => {
    // b's node has an id above the freed ones: they are holes below a live id
    const n = freeIdAllowance(0) + 10
    const enc = new PatchEncoder()
    enc.reset({ a: Array.from({ length: n }, () => ({})), b: {} })
    enc.encode({ op: "replace", path: "/a", value: [] })
    const e = errorOf(() => enc.snapshot({ a: [], b: {} }), "LIMIT")
    expect(e.message).toContain("call reset(state)")
    expect(new PatchDecoder().decodeState(enc.reset({ a: [], b: {} }))).toStrictEqual({ a: [], b: {} })
  })

  test("free ids above the highest live id cost a late joiner nothing (a state that shrank)", () => {
    const enc = new PatchEncoder()
    enc.reset({ keep: { a: 1 }, big: Array.from({ length: 300000 }, (_, i) => ({ i })) })
    enc.encode({ op: "replace", path: "/big", value: [] })
    const snapshot = enc.snapshot({ keep: { a: 1 }, big: [] })
    expect(snapshot.length).toBeLessThan(32)
    const dec = new PatchDecoder()
    expect(dec.decodeState(snapshot)).toStrictEqual({ keep: { a: 1 }, big: [] })
    expect(internals(dec).nodes.kind.length).toBeLessThan(1000)
    const m = enc.encode([{ op: "add", path: "/big/-", value: { i: 1 } }, { op: "add", path: "/x", value: [{}] }])
    expect(dec.decode(m)).toStrictEqual([{ op: "add", path: "/big/0", value: { i: 1 } }, { op: "add", path: "/x", value: [{}] }])
    compareSchema(enc, dec, "after a shrink")
  }) // a state of 300 000 nodes
})

describe("hostile key table", () => {
  test("key ids at or above maxKeys, and huge gaps, are rejected", () => {
    for (const id of [4096, 1e6, 3e7]) {
      // flags 4: K = 1, one run (gap id, length 1), "a"; body: map of one slot referring to the id
      const dec = new PatchDecoder()
      expectQuick(() => errorOf(() => dec.decodeState(bytes(`f0 04 01 01 ${varint(id)} 01 8161 d1 ${varint(2 * id + 1)} 00`)), "MALFORMED"))
    }
    // flags 4 | 32: maxKeys 2^32 - 1 lifts the id bound, the gap bound remains
    errorOf(() => new PatchDecoder().decodeState(bytes(`f0 24 ${varint(2 ** 32 - 1)} 01 01 ${varint(3e7)} 01 8161 d1 ${varint(6e7 + 1)} 00`)), "MALFORMED")
    // maxKeys itself must fit 32 bits
    errorOf(() => new PatchDecoder().decodeState(bytes(`f0 20 ${varint(2 ** 32)} d0`)), "MALFORMED")
  })

  test("runs are ascending and non-empty; ids are counted exactly", () => {
    const state = (h: string) => new PatchDecoder().decodeState(bytes(h))
    expect(state("f0 04 02 02 00 01 00 01 8161 8162 d2 01 00 03 01")).toStrictEqual({ a: 0, b: 1 })
    errorOf(() => state("f0 04 02 02 00 01 00 00 8161 8162 d2 01 00 03 01"), "MALFORMED") // empty run
    errorOf(() => state("f0 04 02 01 00 01 8161 8162 d1 01 00"), "MALFORMED") // fewer ids than K
    errorOf(() => state("f0 04 05 01 00 01 8161 d1 01 00"), "MALFORMED") // K larger than the message
    // the former descending / duplicate run (r07) cannot be written any more: a second run starts after the first
    errorOf(() => state("f0 04 02 02 00 01 01 01 8161 8162 d1 01 00"), "MALFORMED")
  })
})

describe("a failed decodeState", () => {
  test("a snapshot that fails in its header leaves the session as it was", () => {
    const enc = new PatchEncoder({ types: { T: ["a", "b"] }, strings: ["on", "off"] })
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ t: { a: 1, b: 2 }, s: "on" }))
    const other = new PatchEncoder({ types: { T: ["b", "a"] }, strings: ["off", "on"], maxKeys: 7 }).reset({ t: { a: 1, b: 2 } })
    errorOf(() => dec.decodeState(other.slice(0, other.indexOf(0x07, 2))), "MALFORMED")
    expect(dec.decode(enc.encode({ op: "replace", path: "/t/a", value: 5 }))).toStrictEqual([{ op: "replace", path: "/t/a", value: 5 }])
    expect(dec.decode(enc.encode({ op: "replace", path: "/s", value: "on" }))).toStrictEqual([{ op: "replace", path: "/s", value: "on" }])
  })

  test("a snapshot that fails in its body poisons a healthy session until the next snapshot; values still decode", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    const snap = enc.reset({ a: "x".repeat(40), b: [1, 2, 3], k: { alpha: 1 } })
    dec.decodeState(snap)
    const patch = enc.encode({ op: "replace", path: "/b/0", value: 5 })
    const value = enc.encodeValue({ alpha: 2 })
    expect(dec.decodeValue(value)).toStrictEqual({ alpha: 2 })
    errorOf(() => dec.decodeState(snap.subarray(0, snap.length - 30)), "MALFORMED")
    expect(errorOf(() => dec.decode(patch), "POISONED").message).toContain("half-updated")
    // values are self-contained: the half-built key table does not matter to them
    expect(dec.decodeValue(value)).toStrictEqual({ alpha: 2 })
    expect(dec.decodeState(snap)).toStrictEqual({ a: "x".repeat(40), b: [1, 2, 3], k: { alpha: 1 } })
    // the decoder keeps no reference to the snapshot's string pool
    expect(internals(dec).reader.pool).toBe("")
    expect(dec.decode(patch)).toStrictEqual([{ op: "replace", path: "/b/0", value: 5 }])
    expect(dec.decodeValue(value)).toStrictEqual({ alpha: 2 })
  })

  test("a decoder whose first snapshot fails in its body refuses patches; values decode before and after", () => {
    const snap = new PatchEncoder().reset({ k: { alpha: "x".repeat(40) } })
    const dec = new PatchDecoder()
    expect(dec.decodeValue(encodeValue({ alpha: 1 }))).toStrictEqual({ alpha: 1 })
    errorOf(() => dec.decodeState(snap.subarray(0, snap.length - 30)), "MALFORMED")
    expect(dec.decodeValue(encodeValue({ alpha: 1 }))).toStrictEqual({ alpha: 1 })
    expect(errorOf(() => dec.decode(new Uint8Array([0x20, 0, 1])), "POISONED").message).toContain("half-updated")
  })
})

describe("a snapshot that fails after its body started leaves nothing behind", () => {
  // a late join with explicit ids (flag 8): the encoder's live ids are not 0..N-1 after the remove
  const lateJoin = () => {
    const enc = new PatchEncoder()
    enc.reset({ a: [{ x: 1 }, { y: 2 }], b: { c: [1] } })
    enc.encode({ op: "remove", path: "/a/0" })
    const snapshot = enc.snapshot({ a: [{ y: 2 }], b: { c: [1] } })
    expect(snapshot[1] & 8).toBe(8)
    return { enc, snapshot }
  }

  test("a corrupted late join, then the valid one", () => {
    const { enc, snapshot } = lateJoin()
    const bad = snapshot.slice()
    bad[bad.lastIndexOf(0x01)] = 0xcf // the last item of /b/c: a reserved tag, after the other nodes were created
    const dec = new PatchDecoder()
    errorOf(() => dec.decodeState(bad), "MALFORMED")
    expect(dec.decodeState(snapshot)).toStrictEqual({ a: [{ y: 2 }], b: { c: [1] } })
    compareSchema(enc, dec, "after a failed late join")
  })

  test("a late join with one extra byte (flags 8 and 16: the pool check fails after the whole body)", () => {
    const enc = new PatchEncoder()
    enc.reset({ a: [{ name: "x" }, { name: "y" }], b: { s: "hello" } })
    enc.encode({ op: "remove", path: "/a/0" })
    const snapshot = enc.snapshot({ a: [{ name: "y" }], b: { s: "hello" } })
    expect(snapshot[1] & 24).toBe(24)
    const padded = new Uint8Array([...snapshot, 0x20])
    const dec = new PatchDecoder()
    errorOf(() => dec.decodeState(padded), "MALFORMED")
    for (let i = 0; i < 2; i++) {
      expect(dec.decodeState(snapshot)).toStrictEqual({ a: [{ name: "y" }], b: { s: "hello" } })
      compareSchema(enc, dec, "after a failed late join with a pool")
    }
  })

  test("a reset snapshot of another session after a failed late join does not drift", () => {
    const old = new PatchEncoder()
    old.reset({ a: { p: {}, q: {} }, b: {} })
    old.encode([{ op: "remove", path: "/b" }, { op: "add", path: "/b", value: [] }, { op: "remove", path: "/a/p" }])
    const snapshot = old.snapshot({ a: { q: {} }, b: [] })
    const bad = snapshot.slice()
    bad[bad.indexOf(0xb0, 10)] = 0xcf // the last body value (the array b)
    const dec = new PatchDecoder()
    errorOf(() => dec.decodeState(bad), "MALFORMED")
    const enc = new PatchEncoder()
    dec.decodeState(enc.reset({ k: 1, m: { z: 1 }, n: {} }))
    compareSchema(enc, dec, "reset after a failed late join")
    for (const p of [
      { op: "replace", path: "/k", value: 2 },
      { op: "add", path: "/x", value: { deep: {} } },
      { op: "replace", path: "/m/z", value: 3 },
      { op: "add", path: "/n/w", value: 1 },
    ] as JsonPatch[]) {
      expect(dec.decode(enc.encode(p))).toStrictEqual([p])
      compareSchema(enc, dec, "patches after a failed late join")
    }
  })
})

describe("snapshot flags", () => {
  test("flags beyond the known bits are rejected, also above 32 bits", () => {
    // 2^32 + 1: its low 32 bits would read as flag 1
    errorOf(() => new PatchDecoder().decodeState(bytes(`f0 ${varint(2 ** 32 + 1)} 00 05`)), "MALFORMED")
    errorOf(() => new PatchDecoder().decodeState(bytes(`f0 ${varint(512)} 05`)), "MALFORMED")
    expect(new PatchDecoder().decodeState(bytes("f0 00 05"))).toBe(5)
  })

  test("all nine flags together (511) are accepted", () => {
    const print = fingerprint([], [])
    const le = [0, 8, 16, 24].map((s) => ((print >>> s) & 0xff).toString(16).padStart(2, "0")).join(" ")
    const snapshot = bytes([
      `f0 ${varint(511)}`,
      `03 04 ${le} 05`, // body and trailer lengths, fingerprint, epoch 5
      "00 00 0a", // no types, no strings (the fingerprint stands for them), maxKeys 10
      "01 01 00 01 81 61", // key section: one entry, one run (id 0), "a"
      "d1 01 81", // body: a map of one slot, key ref 0, a pooled string of 1 unit
      "01 01 00 01", // id trailer: nextId 1, one run (0, 1)
      "78", // pool: "x"
    ].join(" "))
    const dec = new PatchDecoder()
    expect(dec.decodeState(snapshot)).toStrictEqual({ a: "x" })
    expect(dec.stats).toStrictEqual({ nodes: 1, freeIds: 0, keys: 1, types: 0 })
    expect(dec.decode(bytes("05 20 00 07"))).toStrictEqual([{ op: "replace", path: "/a", value: 7 }])
  })
})

describe("snapshot header checks happen before anything changes", () => {
  test("a body length past the end of the message fails and keeps the session", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ k: 1 }))
    const other = new PatchEncoder().reset({ a: "x".repeat(40) })
    // f0 50 (flags 16 | 64), body length 04: claim 0x7f bytes
    expect(hex(other.subarray(0, 3))).toBe("f05004")
    const cut = other.slice()
    cut[2] = 0x7f
    errorOf(() => dec.decodeState(cut), "MALFORMED")
    expect(dec.decode(enc.encode({ op: "replace", path: "/k", value: 2 }))).toStrictEqual([{ op: "replace", path: "/k", value: 2 }])
  })

  test("an empty key run is MALFORMED (runs are non-empty)", () => {
    const enc = new PatchEncoder()
    enc.reset({ m: { alpha: 1 } })
    const late = hex(enc.snapshot({ m: { alpha: 1 } }))
    // flags 4; key table K = 2, R = 1, run (0, 2), "m", "alpha"; body
    expect(late).toBe(h("f0 04 02 01 00 02 816d 85616c706861 d101 d103 01"))
    expect(new PatchDecoder().decodeState(bytes(late))).toStrictEqual({ m: { alpha: 1 } })
    // R = 2: runs (0, 2) and (0, 0)
    errorOf(() => new PatchDecoder().decodeState(bytes(h("f0 04 02 02 00 02 00 00 816d 85616c706861 d101 d103 01"))), "MALFORMED")
  })
})

describe("free ids at the allowance boundary", () => {
  test("decoder: a snapshot larger than 64 KiB may leave exactly its length in free ids, not one more", () => {
    const N = 70000
    // flags 8; body length; body: an array of N zeros (one node, id 0); trailer: nextId, one run (0, 1)
    const body = `ca${varint(N)}${"00".repeat(N)}`
    const snapshot = (nextId: number): Uint8Array => bytes(`f0 08 ${varint(body.length / 2)} ${body} ${varint(nextId)} 01 00 01`)
    const length = snapshot(N).length
    expect(length).toBeGreaterThan(65536)
    // nextId - 1 live node = the free ids
    expect(new PatchDecoder().decodeState(snapshot(length + 1))).toHaveLength(N)
    errorOf(() => new PatchDecoder().decodeState(snapshot(length + 2)), "MALFORMED")
  })

  test("encoder: free node ids equal to the snapshot length are written, one more is LIMIT", () => {
    const N = 70000
    const enc = new PatchEncoder()
    enc.reset({ a: Array.from({ length: N }, () => ({})), z: {}, s: "" })
    // the array's items free N ids below z
    enc.encode(Array.from({ length: N }, (_, i): JsonPatch => ({ op: "remove", path: `/a/${N - 1 - i}` })))
    const snapshotOf = (n: number): (() => Uint8Array) => () => enc.snapshot({ a: [], z: {}, s: "x".repeat(n) })
    // the snapshot grows by one byte per character here: its length without the string
    const base = snapshotOf(N)().length - N
    const fits = snapshotOf(N - base)()
    expect(fits.length).toBe(N)
    expect(new PatchDecoder().decodeState(fits)).toStrictEqual({ a: [], z: {}, s: "x".repeat(N - base) })
    errorOf(snapshotOf(N - base - 1), "LIMIT")
  })

  test("encoder: free key ids count too (a key table larger than 65 536 that shrank)", () => {
    const N = 70000
    const enc = new PatchEncoder({ maxKeys: 2 * N })
    enc.reset({ m: {} })
    enc.encode(Array.from({ length: N }, (_, i): JsonPatch => ({ op: "add", path: `/m/k${i}`, value: 1 })))
    enc.encode(Array.from({ length: N - 1 }, (_, i): JsonPatch => ({ op: "remove", path: `/m/k${i}` })))
    // key id N - 1 is live, the N - 1 below it are free: more than the decoder accepts for this size
    expect(errorOf(() => enc.snapshot({ m: { [`k${N - 1}`]: 1 } }), "LIMIT").message).toContain("free ids")
    expect(new PatchDecoder().decodeState(enc.reset({ m: { [`k${N - 1}`]: 1 } }))).toStrictEqual({ m: { [`k${N - 1}`]: 1 } })
  })
})

describe("node id runs and varints at their limits", () => {
  test("a run whose ids do not fit 31 bits is malformed (it once wrapped to id 0)", () => {
    // flags 8, body length 1: {}; trailer: nextId 1, R = 1, (start 2^32 as zigzag 2^33, length 1)
    errorOf(() => new PatchDecoder().decodeState(bytes(`f0 08 01 d0 01 01 ${varint(2 ** 33)} 01`)), "MALFORMED")
    errorOf(() => new PatchDecoder().decodeState(bytes(`f0 08 01 d0 01 01 ${varint(2 ** 32)} 01`)), "MALFORMED")
  })
})
