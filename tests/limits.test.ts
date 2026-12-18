import { describe, test, expect } from "vite-plus/test"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"

import { PatchEncoder, PatchDecoder, encodeValue, decodeValue, type JsonPatch } from "../src/index"
import { MAX_DEPTH } from "../src/codec/tags"
import { Writer, allocBytes, varintSize } from "../src/codec/writer"
import { CHUNK } from "../src/limits"
import { bytes, varint, errorOf, internals, withAllocFailure } from "./helpers"

// Sizes and nesting at their limits.
// Regression tests, named by the behaviour they pin.

describe("large messages", () => {
  test("a message larger than a chunk gets an exact buffer; later messages start a fresh chunk", () => {
    const enc = new PatchEncoder()
    enc.reset({ a: "" })
    const big = enc.encode({ op: "replace", path: "/a", value: "x".repeat(200000) })
    expect(big.buffer.byteLength).toBe(big.length)
    const small = enc.encode({ op: "replace", path: "/a", value: "y" })
    expect(small.buffer.byteLength).toBe(65536)
    expect(new PatchDecoder().decodeValue(encodeValue("z".repeat(70000)))).toBe("z".repeat(70000))
  })

  test("the snapshot writers do not keep a huge buffer", () => {
    const enc = new PatchEncoder()
    const huge = { s: "x".repeat(3e6), l: Array.from({ length: 500000 }, (_, i) => i) }
    enc.reset(huge)
    enc.snapshot(huge)
    expect(internals(enc).body.buf.length).toBeLessThanOrEqual(1 << 22)
    expect(internals(enc).poolBytes.buf.length).toBeLessThanOrEqual(1 << 22)
  })
})

describe("nesting depth", () => {
  const nest = (n: number): unknown => { let v: unknown = 0; for (let i = 0; i < n; i++) { v = [v] } return v }

  test("hostile deep input is rejected with a clear error, not a stack overflow", () => {
    const n = 200000
    const value = new Uint8Array(n + 1).fill(0xb1)
    value[n] = 0
    expect(errorOf(() => decodeValue(value), "LIMIT").message).toContain(`deeper than ${MAX_DEPTH}`)
    const snap = new Uint8Array(n + 2).fill(0xb1)
    snap[0] = 0xf0
    snap[1] = 0
    snap[n + 1] = 0
    errorOf(() => new PatchDecoder().decodeState(snap), "LIMIT")
  })

  test.each([true, false])("MAX_DEPTH levels encode and decode, one more is rejected (codegen %s)", (codegen) => {
    const enc = new PatchEncoder({ codegen })
    const dec = new PatchDecoder({ codegen })
    expect(dec.decodeState(enc.reset(nest(MAX_DEPTH)))).toStrictEqual(nest(MAX_DEPTH))
    expect(new PatchDecoder({ codegen }).decodeState(enc.snapshot(nest(MAX_DEPTH)))).toStrictEqual(nest(MAX_DEPTH))
    errorOf(() => new PatchEncoder({ codegen }).reset(nest(MAX_DEPTH + 1)), "LIMIT")
    expect(decodeValue(encodeValue(nest(MAX_DEPTH)))).toStrictEqual(nest(MAX_DEPTH))
    errorOf(() => encodeValue(nest(MAX_DEPTH + 1)), "LIMIT")
    errorOf(() => decodeValue(new Uint8Array([...new Array(MAX_DEPTH + 1).fill(0xb1), 0])), "LIMIT")
    // a tree that grows deeper by patches
    const e2 = new PatchEncoder({ codegen })
    const d2 = new PatchDecoder({ codegen })
    d2.decodeState(e2.reset({ a: nest(MAX_DEPTH - 2) }))
    errorOf(() => e2.encode({ op: "replace", path: "/a" + "/0".repeat(MAX_DEPTH - 2), value: [[1]] }), "LIMIT")
    const ok = e2.reset({ a: nest(MAX_DEPTH - 2) })
    d2.decodeState(ok)
    expect(d2.decode(e2.encode({ op: "replace", path: "/a" + "/0".repeat(MAX_DEPTH - 2), value: [1] }))).toHaveLength(1)
  })

  test("toJSON returning the object itself is encoded by its own keys, as JSON.stringify does", () => {
    class C { public a = 1; toJSON () { return this } }
    expect(decodeValue(encodeValue({ c: new C() }))).toStrictEqual({ c: { a: 1 } })
    expect(new PatchDecoder().decodeState(new PatchEncoder().reset({ c: new C() }))).toStrictEqual({ c: { a: 1 } })
    const loop: any = { toJSON () { return { inner: loop } } }
    errorOf(() => encodeValue(loop), "LIMIT")
    errorOf(() => new PatchEncoder().reset(loop), "LIMIT")
  })
})

describe("type indexes fit 16 bits", () => {
  test("more than 65536 types are rejected on both sides", () => {
    const N = 65537
    const parts = [`f0 01 ${varint(N)}`]
    for (let i = 0; i < N; i++) { parts.push("80 00") }
    parts.push("c0")
    errorOf(() => new PatchDecoder().decodeState(bytes(parts.join(""))), "MALFORMED")
    const types: Record<string, string[]> = {}
    for (let i = 0; i < N; i++) { types["T" + i] = [] }
    errorOf(() => new PatchEncoder({ types }), "INVALID_OPTION")
  })
})

describe("rarely taken paths", () => {
  test("decoder", () => {
    // ids left in the runs after the body (an array of 3 items: 4 body bytes, 1 node, 2 ids)
    errorOf(() => new PatchDecoder().decodeState(bytes("f0 08 04 b3 00 00 00 02 01 00 02")), "MALFORMED")
    errorOf(() => new PatchDecoder().decodeState(bytes("f0 80 04 c0")), "MALFORMED") // unknown flag
    errorOf(() => new PatchDecoder().decodeState(bytes("f0 24 01 02 01 00 02 8161 8162 d0")), "MALFORMED") // K > maxKeys
    const enc = new PatchEncoder({ types: { P: ["x"] } })
    const dec = new PatchDecoder({ types: { P: ["x"] } })
    expect(dec.decodeState(enc.reset({ x: 1 }, { types: false }))).toStrictEqual({ x: 1 })
    expect(dec.decodeState(enc.snapshot({ x: 1 }, { types: false }))).toStrictEqual({ x: 1 })
  })

  test("encoder", () => {
    const enc = new PatchEncoder()
    enc.reset({ a: 1 })
    errorOf(() => enc.encode(null as unknown as JsonPatch), "UNSUPPORTED")
    errorOf(() => enc.encode({ op: "add", path: 5 } as unknown as JsonPatch), "BAD_PATH")
    expect(decodeValue(encodeValue({ d: { toJSON: () => new Date(2) } }))).toStrictEqual({ d: new Date(2) })
    const s = { d: { toJSON: () => new Date(3) } }
    const e2 = new PatchEncoder()
    e2.reset(s)
    expect(new PatchDecoder().decodeState(e2.snapshot(s))).toStrictEqual({ d: new Date(3) })
    errorOf(() => e2.snapshot({ d: { k: 1 } }), "OUT_OF_SYNC")
    const e3 = new PatchEncoder()
    e3.reset({ d: { k: 1 } })
    errorOf(() => e3.snapshot({ d: { toJSON: () => new Date(3) } }), "OUT_OF_SYNC")
    // typed objects nested past the limit in a detached value
    const types = { T: ["t"] }
    let v: unknown = 0
    for (let i = 0; i < MAX_DEPTH + 1; i++) { v = { t: v } }
    errorOf(() => encodeValue(v, { types }), "LIMIT")
    // and class instances that miss a prop (read as for…in lists them)
    class N { constructor (public t: unknown) {} }
    let n: unknown = 0
    for (let i = 0; i < MAX_DEPTH + 1; i++) { n = new N(n) }
    errorOf(() => encodeValue(n, { types: { T: ["t", "u"] } }), "LIMIT")
  })

  test("a buffer the engine cannot allocate is LIMIT, not a RangeError", () => {
    // longer than any typed array: rejected at once, nothing is allocated
    const huge = 2 ** 53
    expect(errorOf(() => allocBytes(huge), "LIMIT").message).toBe(`Cannot encode: a message of ${huge} bytes is more than this engine can allocate`)
    const w = new Writer(16, false)
    w.u8(1)
    errorOf(() => w.ensure(huge), "LIMIT")
    // the writer is still usable
    w.u8(2)
    expect([...w.buf.subarray(0, w.pos)]).toStrictEqual([1, 2])
  })

  test("the allocation-failure swap leaves nothing behind: a buffer created during it makes plain Uint8Array views", () => {
    // the shared message writer gets a new chunk during the swap (an oversized message drops the old one) and keeps it:
    // later messages are views of it
    withAllocFailure(() => false, () => {
      encodeValue("x".repeat(CHUNK + 10))
      encodeValue(1)
    })
    expect(Object.getPrototypeOf(encodeValue({ a: 1 }))).toBe(Uint8Array.prototype)
    expect(() => withAllocFailure(() => false, async () => 1)).toThrow("returned a promise")
  })

  test("a buffer that is not allocated at twice its size is allocated at its size", () => {
    const w = new Writer(16, false)
    withAllocFailure((n) => n > 1000, () => w.ensure(600))
    expect(w.buf.length).toBe(600)
  })

  test("a patch message whose copy out of its oversized buffer cannot be allocated is LIMIT, and the encoder is poisoned", () => {
    const state = (): object => ({ list: ["a", "b", "c"] })
    const patch = { op: "add", path: "/list/0", value: "x".repeat(CHUNK + 10) } as const
    const probe = new PatchEncoder()
    probe.reset(state())
    const length = probe.encode(patch).length
    const enc = new PatchEncoder()
    enc.reset(state())
    // only the exact copy fails (the writer's buffers have other lengths)
    const e = withAllocFailure((n) => n === length, () => errorOf(() => enc.encode(patch), "LIMIT"))
    expect(e.message).toBe(`Cannot encode: a message of ${length} bytes is more than this engine can allocate`)
    // its schema has the op that no client got: refused until reset
    errorOf(() => enc.encode({ op: "replace", path: "/list/1", value: "B" }), "POISONED")
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset(state()))
    expect(dec.decode(enc.encode(patch))).toStrictEqual([{ op: "add", path: "/list/0", value: patch.value }])
  })

  test("a binary value larger than the engine allocates is LIMIT, when it is encoded and when it is decoded", () => {
    const big = new Uint8Array(150000)
    for (const value of [big, big.buffer, new DataView(big.buffer)]) {
      errorOf(() => withAllocFailure((n) => n > 100000, () => encodeValue(value)), "LIMIT")
    }
    const message = encodeValue({ b: new Uint8Array(1000) })
    const e = withAllocFailure((n) => n === 1000, () => errorOf(() => decodeValue(message), "LIMIT"))
    expect(e.message).toBe("Cannot decode value: a binary value of 1000 bytes is more than this engine can allocate")
    expect(decodeValue(message)).toStrictEqual({ b: new Uint8Array(1000) })
  })

  test("a long string is reserved at its exact UTF-8 length when 3 bytes per unit cannot be allocated; LIMIT reports what it needs", () => {
    const cap = 150000
    const ascii = "a".repeat(100000)
    // 3 bytes per unit (300 000) is more than the engine allocates, the string's 100 000 bytes are not
    for (const f of [() => encodeValue(ascii), () => encodeValue({ [ascii]: 1 }), () => new PatchEncoder().reset({ s: ascii })]) {
      const out = withAllocFailure((n) => n > cap, f)
      expect(out.length).toBeGreaterThan(100000)
      expect(out.length).toBeLessThan(100016)
    }
    expect(decodeValue(withAllocFailure((n) => n > cap, () => encodeValue(ascii)))).toBe(ascii)
    // a string that does not fit at its exact length either: the message names its exact size
    const wide = "é".repeat(100000)
    const e = withAllocFailure((n) => n > cap, () => errorOf(() => encodeValue(wide), "LIMIT"))
    expect(e.message).toBe(`Cannot encode: a message of ${1 + varintSize(3 * wide.length) + 2 * wide.length} bytes is more than this engine can allocate`)
  })

  test("a snapshot whose parts are allocated but not the snapshot itself is LIMIT", () => {
    const s = "a".repeat(100000)
    const snapshot = new PatchEncoder().reset({ s })
    // the pool of 100 000 bytes fits, the snapshot (header, body and pool) does not
    const e = withAllocFailure((n) => n > s.length + 2, () => errorOf(() => new PatchEncoder().reset({ s }), "LIMIT"))
    expect(e.message).toBe(`Cannot encode: a message of ${snapshot.length} bytes is more than this engine can allocate`)
  })

  test("encodes nested deeper than the retained writer levels", () => {
    const enc = new PatchEncoder()
    const nested = (n: number): unknown => n === 0 ? "x" : { toJSON: () => enc.encodeValue(nested(n - 1)) }
    let bytesOut: Uint8Array = enc.encodeValue(nested(8))
    for (let i = 0; i < 8; i++) { bytesOut = decodeValue<Uint8Array>(bytesOut) }
    expect(decodeValue(bytesOut)).toBe("x")
  })

  test("a long-lived codec keeps no prototype it classified alive (nor the realm it belongs to)", async () => {
    setFlagsFromString("--expose-gc")
    const gc = runInNewContext("gc") as () => void
    const enc = new PatchEncoder()
    const refs: Array<WeakRef<object>> = []
    const encodeMany = (): void => {
      for (let i = 0; i < 300; i++) {
        const value = new (class { public a = i })()
        refs.push(new WeakRef(Object.getPrototypeOf(value) as object))
        expect(decodeValue(enc.encodeValue(value))).toStrictEqual({ a: i })
      }
    }
    encodeMany()
    // a WeakRef holds its target until the job ends
    await new Promise((resolve) => setTimeout(resolve, 0))
    gc()
    // the last two prototypes are kept for the next lookups
    expect(refs.filter((r) => r.deref() !== undefined).length).toBeLessThanOrEqual(2)
  })
})
