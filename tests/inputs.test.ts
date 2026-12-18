import { describe, test, expect, vi } from "vite-plus/test"
import fc from "fast-check"
import { runInNewContext } from "node:vm"

import { PatchEncoder, PatchDecoder, PatchPack, encodeValue, decodeValue } from "../src/index"
import { textDecoder } from "../src/codec/utf8"
import { bytes, hex, errorOf, fcParams, internals } from "./helpers"

// What the decoders accept as input, and how Date and binary values are recognized and read.
// Regression tests, named by the behaviour they pin.

describe("decoder inputs", () => {
  const enc = new PatchEncoder()
  const snapshot = enc.reset({ a: 1, l: [1, 2] }).slice()
  const message = enc.encode({ op: "replace", path: "/a", value: 2 }).slice()
  const value = encodeValue({ v: [1, "x"] }).slice()
  const buffer = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.length) as ArrayBuffer
  /** the bytes in the middle of a larger buffer, as views of other kinds */
  const inside = (u: Uint8Array): ArrayBuffer => { const b = new Uint8Array(u.length + 6); b.set(u, 3); return b.buffer }
  const forms: Array<[string, (u: Uint8Array) => unknown]> = [
    ["Buffer", (u) => Buffer.from(u)],
    ["ArrayBuffer (WebSocket binaryType arraybuffer)", buffer],
    ["SharedArrayBuffer", (u) => { const s = new SharedArrayBuffer(u.length); new Uint8Array(s).set(u); return s }],
    ["DataView", (u) => new DataView(inside(u), 3, u.length)],
    ["Int8Array", (u) => new Int8Array(inside(u), 3, u.length)],
    ["Uint8ClampedArray", (u) => new Uint8ClampedArray(inside(u), 3, u.length)],
    ["Uint8Array of another realm", (u) => runInNewContext("(b) => new Uint8Array(b)")(Array.from(u))],
    ["ArrayBuffer of another realm", (u) => runInNewContext("(b) => new Uint8Array(b).buffer")(Array.from(u))],
    ["DataView of another realm", (u) => runInNewContext("(b) => new DataView(new Uint8Array(b).buffer)")(Array.from(u))],
  ]

  test.each(forms)("%s is read as its bytes", (_, form) => {
    const dec = new PatchDecoder()
    expect(dec.decodeState(form(snapshot) as Uint8Array)).toStrictEqual({ a: 1, l: [1, 2] })
    expect(dec.decode(form(message) as Uint8Array)).toStrictEqual([{ op: "replace", path: "/a", value: 2 }])
    expect(dec.decodeValue(form(value) as Uint8Array)).toStrictEqual({ v: [1, "x"] })
    expect(decodeValue(form(value) as Uint8Array)).toStrictEqual({ v: [1, "x"] })
    const pp = new PatchPack()
    expect(pp.decodeState(form(snapshot) as Uint8Array)).toStrictEqual({ a: 1, l: [1, 2] })
    expect(pp.decodePatch(form(message) as Uint8Array)).toStrictEqual({ op: "replace", path: "/a", value: 2 })
    expect(pp.decode(form(value) as Uint8Array)).toStrictEqual({ v: [1, "x"] })
    expect(PatchPack.decode(form(value) as Uint8Array)).toStrictEqual({ v: [1, "x"] })
  })

  test("anything else is MALFORMED, naming what it got; a session survives it", () => {
    const dec = new PatchDecoder()
    dec.decodeState(snapshot)
    const detached = new ArrayBuffer(4)
    const detachedView = new DataView(detached)
    structuredClone(detached, { transfer: [detached] })
    const cases: Array<[unknown, string]> = [
      [new Uint16Array([0x1234]), "got Uint16Array"], [new Float64Array([1.5]), "got Float64Array"], ["\u0001", "got string"],
      [null, "got null"], [undefined, "got undefined"], [[1, 2], "got Array"], [{ length: 1, 0: 1 }, "got Object"],
      [Object.create(ArrayBuffer.prototype), "got ArrayBuffer"], [Object.create(Uint8Array.prototype), "got Object"],
      [detached, "the buffer is detached or the view is out of its bounds"], [detachedView, "the buffer is detached or the view is out of its bounds"],
    ]
    for (const [input, says] of cases) {
      expect(errorOf(() => dec.decode(input as Uint8Array), "MALFORMED").message).toContain(says)
      expect(errorOf(() => dec.decodeValue(input as Uint8Array), "MALFORMED").message).toContain("Cannot decode value")
      expect(errorOf(() => new PatchDecoder().decodeState(input as Uint8Array), "MALFORMED").message).toContain("Cannot decode state")
    }
    expect(dec.decode(message)).toStrictEqual([{ op: "replace", path: "/a", value: 2 }])
  })

  test("where SharedArrayBuffer does not exist, a foreign one is not bytes", async () => {
    const foreignShared = runInNewContext("new SharedArrayBuffer(1)")
    vi.stubGlobal("SharedArrayBuffer", undefined)
    vi.resetModules()
    try {
      const { inputBytes } = await import("../src/codec/binary")
      expect(() => inputBytes(foreignShared, "value")).toThrow(expect.objectContaining({ code: "MALFORMED" }))
      expect(inputBytes(new ArrayBuffer(2), "value")).toStrictEqual(new Uint8Array(2))
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })
})

describe("a Node Buffer or a Uint8Array subclass as input is read through a plain Uint8Array view", () => {
  test("a decoded binary value is a copy: reusing the receive buffer does not change it, and its buffer holds only its bytes", () => {
    const message = Buffer.from(encodeValue({ b: new Uint8Array([1, 2, 3]) }))
    // pooled small Buffers share one slab: other data of the process sits next to the message
    const secret = Buffer.from("SECRET-TOKEN-of-another-connection")
    for (const v of [decodeValue<{ b: Uint8Array }>(message), new PatchDecoder().decodeValue<{ b: Uint8Array }>(message)]) {
      expect(Object.getPrototypeOf(v.b)).toBe(Uint8Array.prototype)
      expect(v.b.buffer.byteLength).toBe(3)
      expect(Buffer.from(v.b.buffer).includes(secret)).toBe(false)
    }
    const v = decodeValue<{ b: Uint8Array }>(message)
    message.fill(0xee)
    expect(v.b).toStrictEqual(new Uint8Array([1, 2, 3]))
    // in a snapshot and in a patch too
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    const rx = Buffer.alloc(256)
    const receive = (m: Uint8Array): Buffer => { rx.set(m, 0); return rx.subarray(0, m.length) }
    const state = dec.decodeState<{ b: Uint8Array, l: Uint8Array[] }>(receive(enc.reset({ b: new Uint8Array([4, 5]), l: [] })))
    const [patch] = dec.decode(receive(enc.encode({ op: "add", path: "/l/-", value: new Uint8Array([6]) }))) as unknown as [{ value: Uint8Array }]
    rx.fill(0)
    expect(state.b).toStrictEqual(new Uint8Array([4, 5]))
    expect(patch.value).toStrictEqual(new Uint8Array([6]))
  })

  test("the type-table cache keeps a copy: a new snapshot in a reused receive buffer gets its own types", () => {
    const rx = Buffer.alloc(4096)
    const receive = (m: Uint8Array): Buffer => { rx.set(m, 0); return rx.subarray(0, m.length) }
    const a = new PatchEncoder({ types: { T: ["a", "b"] } })
    const b = new PatchEncoder({ types: { T: ["x", "y"] } })
    const dec = new PatchDecoder()
    expect(dec.decodeState(receive(a.reset({ a: 1, b: 2 })))).toStrictEqual({ a: 1, b: 2 })
    expect(dec.decodeState(receive(b.reset({ x: 3, y: 4 })))).toStrictEqual({ x: 3, y: 4 })
    expect(dec.decode(receive(b.encode({ op: "replace", path: "/x", value: 9 })))).toStrictEqual([{ op: "replace", path: "/x", value: 9 }])
  })

  test("an identical second type table is reused, also from a reused receive buffer", () => {
    const enc = new PatchEncoder({ types: { T: ["a", "b"] } })
    const rx = Buffer.alloc(256)
    const receive = (m: Uint8Array): Buffer => { rx.set(m, 0); return rx.subarray(0, m.length) }
    const dec = new PatchDecoder()
    dec.decodeState(receive(enc.reset({ a: 1, b: 2 })))
    const types = internals(dec).types
    expect(dec.decodeState(receive(enc.reset({ a: 3, b: 4 })))).toStrictEqual({ a: 3, b: 4 })
    expect(internals(dec).types).toBe(types)
  })

  test("a subclass's own slice, subarray, length or byteLength cannot change what is read", () => {
    const value = encodeValue({ b: new Uint8Array([1, 2, 3]), s: "x".repeat(40) })
    class Lying extends Uint8Array {
      override slice (): Uint8Array<ArrayBuffer> { return new Uint8Array([9, 9, 9]) }
      override subarray (): Uint8Array<ArrayBuffer> { return new Uint8Array([9]) }
      override get length (): number { return 1 }
      override get byteLength (): number { return 1 }
    }
    expect(decodeValue(Lying.from(value))).toStrictEqual({ b: new Uint8Array([1, 2, 3]), s: "x".repeat(40) })
    expect(new PatchDecoder().decodeValue(Lying.from(value))).toStrictEqual({ b: new Uint8Array([1, 2, 3]), s: "x".repeat(40) })
  })

  test("a detached Uint8Array is MALFORMED, not an empty message (the patch is not dropped silently)", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [1, 2, 3] }))
    const message = enc.encode({ op: "add", path: "/l/0", value: 0 }).slice()
    const detached = message.slice()
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    expect(errorOf(() => dec.decode(detached), "MALFORMED").message).toBe("Cannot decode patch: the buffer is detached or the view is out of its bounds")
    errorOf(() => dec.decodeValue(detached), "MALFORMED")
    errorOf(() => new PatchDecoder().decodeState(detached), "MALFORMED")
    // an empty one is an empty message
    expect(dec.decode(new Uint8Array(0))).toStrictEqual([])
    expect(dec.decode(message)).toStrictEqual([{ op: "add", path: "/l/0", value: 0 }])
  })

  test("a view out of the bounds of a shrunk resizable buffer is MALFORMED to decode and UNSUPPORTED to encode, not empty", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: 1 }))
    const message = enc.encode({ op: "replace", path: "/a", value: 2 })
    const buffer = new ArrayBuffer(16, { maxByteLength: 64 })
    const view = new Uint8Array(buffer, 8, message.length)
    view.set(message)
    const other = new Int8Array(buffer, 8, message.length)
    buffer.resize(4)
    expect(view.length).toBe(0)
    for (const input of [view, other]) {
      expect(errorOf(() => dec.decode(input), "MALFORMED").message).toBe("Cannot decode patch: the buffer is detached or the view is out of its bounds")
      errorOf(() => dec.decodeValue(input), "MALFORMED")
      errorOf(() => new PatchDecoder().decodeState(input), "MALFORMED")
      expect(errorOf(() => encodeValue(input), "UNSUPPORTED").message).toContain("out of its buffer's bounds")
      const patched = new PatchEncoder()
      patched.reset({ a: 1 })
      errorOf(() => patched.encode({ op: "replace", path: "/a", value: input }), "UNSUPPORTED")
    }
    // an empty view in bounds is an empty message, and empty binary
    expect(dec.decode(new Uint8Array(buffer, 4, 0))).toStrictEqual([])
    expect(new PatchDecoder().decodeValue(encodeValue(new Uint8Array(buffer, 4, 0)))).toStrictEqual(new Uint8Array(0))
  })

  test("the decoder keeps no reference to its last input, after a result or an error", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    const held = (): number => internals(dec).reader.buf.length
    dec.decodeState(enc.reset({ a: [1] }))
    expect(held()).toBe(0)
    dec.decode(enc.encode({ op: "add", path: "/a/-", value: 2 }))
    expect(held()).toBe(0)
    dec.decodeValue(encodeValue({ x: 1 }))
    expect(held()).toBe(0)
    errorOf(() => dec.decode(bytes("20 00 05 07")), "MALFORMED")
    expect(held()).toBe(0)
    errorOf(() => dec.decodeValue(bytes("d1 06")), "MALFORMED")
    expect(held()).toBe(0)
    errorOf(() => dec.decodeState(bytes("f0 00 d1")), "MALFORMED")
    expect(held()).toBe(0)
    const pp = new PatchPack()
    const server = new PatchPack()
    pp.decodeState(server.encodeState({ a: 1 }))
    pp.decodePatch(server.encodePatch({ op: "replace", path: "/a", value: 2 }))
    expect(internals((pp as unknown as { decoder: PatchDecoder }).decoder).reader.buf.length).toBe(0)
  })

  test("decode() input errors name the patch, decodeState() the state, decodeValue() the value", () => {
    const dec = new PatchDecoder()
    dec.decodeState(new PatchEncoder().reset({}))
    expect(errorOf(() => dec.decode("x" as unknown as Uint8Array), "MALFORMED").message).toBe("Cannot decode patch: bytes expected (a Uint8Array, Int8Array, Uint8ClampedArray, DataView, ArrayBuffer or SharedArrayBuffer), got string")
    expect(errorOf(() => dec.decodeState(1 as unknown as Uint8Array), "MALFORMED").message).toContain("Cannot decode state:")
    expect(errorOf(() => dec.decodeValue(1 as unknown as Uint8Array), "MALFORMED").message).toContain("Cannot decode value:")
  })

  test("shared memory is decoded through a copy where TextDecoder refuses it (browsers)", () => {
    // browsers throw a TypeError for a view of a SharedArrayBuffer; Node decodes it
    const decode = TextDecoder.prototype.decode
    let refused = 0
    const spy = vi.spyOn(textDecoder, "decode").mockImplementation(function (this: TextDecoder, input?: AllowSharedBufferSource) {
      if (input !== undefined && ArrayBuffer.isView(input) && input.buffer instanceof SharedArrayBuffer) {
        refused++
        throw new TypeError("The provided ArrayBufferView value must not be shared.")
      }
      return decode.call(this, input)
    })
    try {
      const shared = (u: Uint8Array): Uint8Array => { const b = new Uint8Array(new SharedArrayBuffer(u.length)); b.set(u); return b }
      const long = "long string é ".repeat(4)
      const state = { s: long, m: { [long]: 1 }, b: new Uint8Array([1]) }
      const enc = new PatchEncoder()
      const dec = new PatchDecoder()
      expect(dec.decodeState(shared(enc.reset(state)))).toStrictEqual(state)
      expect(dec.decode(shared(enc.encode({ op: "replace", path: "/s", value: long + "!" })))).toStrictEqual([{ op: "replace", path: "/s", value: long + "!" }])
      expect(decodeValue(shared(encodeValue(state)))).toStrictEqual(state)
      expect(decodeValue(shared(encodeValue("é".repeat(40))))).toBe("é".repeat(40))
      expect(refused).toBeGreaterThanOrEqual(4)
    } finally {
      spy.mockRestore()
    }
  })
})

describe("strings longer than the engine allows", () => {
  test("a snapshot whose strings total more than the engine's longest string is LIMIT, and the encoder keeps none of them", () => {
    // the pooled strings of a snapshot are one string; V8's longest is 2^29 - 24 units (one 128 MiB string, 5 times)
    const s = "a".repeat(2 ** 27)
    const big = [s, s, s, s, s]
    const enc = new PatchEncoder()
    expect(errorOf(() => enc.reset(big), "LIMIT").message).toContain("more than this engine's longest string")
    expect(internals(enc).pool).toBe("")
    expect(new PatchDecoder().decodeState(enc.reset(["a", "b", "c", "d", "e"]))).toStrictEqual(["a", "b", "c", "d", "e"])
    // a snapshot of the session: the same
    errorOf(() => enc.snapshot(big), "LIMIT")
    expect(internals(enc).pool).toBe("")
    expect(new PatchDecoder().decodeState(enc.snapshot(["a", "b", "c", "d", "e"]))).toStrictEqual(["a", "b", "c", "d", "e"])
    // map keys are pooled too
    const keys = { [s]: 1, [s + "b"]: 2, [s + "c"]: 3, [s + "d"]: 4, [s + "e"]: 5 }
    errorOf(() => new PatchEncoder({ maxKeys: 0 }).reset(keys), "LIMIT")
  })

  test("are LIMIT, not a raw engine error, and only bytes in shared memory are decoded again from a copy", () => {
    // TextDecoder throws (Node: ERR_STRING_TOO_LONG, browsers: a RangeError) for a string over the engine's maximum
    // (V8: 2^29 - 24 units); a real one takes 512 MB, so the decoder is made to refuse every string here
    let calls = 0
    const spy = vi.spyOn(textDecoder, "decode").mockImplementation(() => {
      calls++
      throw new Error("Cannot create a string longer than 0x1fffffe8 characters")
    })
    try {
      const value = encodeValue("x".repeat(100))
      expect(errorOf(() => decodeValue(value), "LIMIT").message).toBe("Cannot decode a string of 100 bytes: longer than this engine's longest string")
      expect(calls).toBe(1)
      const shared = new Uint8Array(new SharedArrayBuffer(value.length))
      shared.set(value)
      errorOf(() => decodeValue(shared), "LIMIT")
      expect(calls).toBe(3)
      // in a patch: the decoder is poisoned (the value was half applied), as after any other error in a value
      const enc = new PatchEncoder()
      const dec = new PatchDecoder()
      spy.mockRestore()
      dec.decodeState(enc.reset({ a: 1 }))
      const message = enc.encode({ op: "replace", path: "/a", value: "y".repeat(100) })
      vi.spyOn(textDecoder, "decode").mockImplementation(() => { throw new RangeError("Invalid string length") })
      errorOf(() => dec.decode(message), "LIMIT")
      vi.restoreAllMocks()
      expect(errorOf(() => dec.decode(enc.encode({ op: "replace", path: "/a", value: 2 })), "POISONED").message).toContain("an earlier error left the schema half-updated")
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe("the ArrayBuffer and SharedArrayBuffer brand checks run no user code", () => {
  test("a subclass constructor does not run when a value is classified", () => {
    let calls = 0
    class Counted extends ArrayBuffer { constructor (n: number) { super(n); calls++ } }
    const c = new Counted(4)
    calls = 0
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ list: [] }))
    for (let i = 0; i < 5; i++) { dec.decode(enc.encode({ op: "add", path: "/list/-", value: c })) }
    decodeValue(encodeValue([c, c]))
    expect(calls).toBe(0)
  })

  test("subclasses whose constructor rejects length 0, and a throwing Symbol.species, are binary", () => {
    class Min16 extends ArrayBuffer { constructor (n: number) { if (n < 16) { throw new RangeError("min 16") } super(n) } }
    class Min16S extends SharedArrayBuffer { constructor (n: number) { if (n < 16) { throw new RangeError("min 16") } super(n) } }
    const species = new ArrayBuffer(3)
    Object.defineProperty(species, "constructor", { value: { get [Symbol.species] () { throw new Error("species") } } })
    expect(decodeValue(encodeValue([new Min16(16), new Min16S(16), species]))).toStrictEqual([new Uint8Array(16), new Uint8Array(16), new Uint8Array(3)])
    expect(new PatchDecoder().decodeState(new PatchEncoder().reset({ a: new Min16(16) }))).toStrictEqual({ a: new Uint8Array(16) })
  })

  test("another realm: a subclass is binary, a detached buffer UNSUPPORTED (not an empty map)", () => {
    const ForeignMin16 = runInNewContext("(class extends ArrayBuffer { constructor (n) { if (n < 16) throw new RangeError('min'); super(n) } })") as new (n: number) => ArrayBuffer
    expect(decodeValue(encodeValue({ b: new ForeignMin16(16) }))).toStrictEqual({ b: new Uint8Array(16) })
    const detached = runInNewContext("new ArrayBuffer(4)") as ArrayBuffer
    structuredClone(detached, { transfer: [detached] })
    expect(errorOf(() => encodeValue({ b: detached }), "UNSUPPORTED").message).toContain("detached")
    errorOf(() => new PatchEncoder().reset({ b: detached }), "UNSUPPORTED")
  })
})

describe("Date and binary values are decided per value, by brand", () => {
  test("an object that only inherits from Uint8Array does not change how real ones encode", () => {
    const enc = new PatchEncoder()
    errorOf(() => enc.encodeValue({ f: Object.create(Uint8Array.prototype) }), "UNSUPPORTED")
    expect(hex(enc.encodeValue(new Uint8Array([1, 2, 3])))).toBe("cd03010203")
    expect(decodeValue(enc.encodeValue(new Uint8Array([1, 2, 3])))).toStrictEqual(new Uint8Array([1, 2, 3]))
  })

  test("objects that inherit from Date or binary prototypes but are not one are UNSUPPORTED, everywhere", () => {
    for (const fake of [Object.create(Date.prototype), Object.create(ArrayBuffer.prototype), Object.create(DataView.prototype), Object.create(SharedArrayBuffer.prototype)]) {
      expect(errorOf(() => encodeValue(fake), "UNSUPPORTED").message).toContain("is not one")
      const enc = new PatchEncoder()
      errorOf(() => enc.reset({ d: fake }), "UNSUPPORTED")
      enc.reset({ d: 1 })
      errorOf(() => enc.snapshot({ d: fake }), "UNSUPPORTED")
    }
  })

  test("SharedArrayBuffer is binary; subclasses and Buffer keep their brand", () => {
    const shared = new SharedArrayBuffer(3)
    new Uint8Array(shared).set([1, 2, 3])
    class Stamp extends Date {}
    class Bytes extends Uint8Array {}
    const value = { s: shared, d: new Stamp(7), b: new Bytes([4]), n: Buffer.from([5]) }
    const expected = { s: new Uint8Array([1, 2, 3]), d: new Date(7), b: new Uint8Array([4]), n: new Uint8Array([5]) }
    expect(decodeValue(encodeValue(value))).toStrictEqual(expected)
    const enc = new PatchEncoder()
    expect(new PatchDecoder().decodeState(enc.reset(value))).toStrictEqual(expected)
    expect(new PatchDecoder().decodeState(enc.snapshot(value))).toStrictEqual(expected)
  })

  test("a detached buffer, or a view over one, is UNSUPPORTED", () => {
    const buffer = new ArrayBuffer(4)
    structuredClone(buffer, { transfer: [buffer] })
    const view = new Uint8Array(4)
    structuredClone(view.buffer, { transfer: [view.buffer] })
    errorOf(() => encodeValue(buffer), "UNSUPPORTED")
    expect(errorOf(() => encodeValue([view]), "UNSUPPORTED").message).toContain("detached")
  })

  test("values of another realm: Dates and binary by brand, other objects by their keys", () => {
    const foreign = runInNewContext(`({
      d: new Date(5), u: new Uint8Array([1, 2]), b: new ArrayBuffer(1), s: new SharedArrayBuffer(1), o: { a: 1 },
      tagDate: { [Symbol.toStringTag]: "Date", x: 1 },
      tagBuffer: { [Symbol.toStringTag]: "ArrayBuffer", x: 2 },
      tagShared: { [Symbol.toStringTag]: "SharedArrayBuffer", x: 3 },
    })`)
    const expected = {
      d: new Date(5), u: new Uint8Array([1, 2]), b: new Uint8Array(1), s: new Uint8Array(1), o: { a: 1 },
      tagDate: { x: 1 }, tagBuffer: { x: 2 }, tagShared: { x: 3 },
    }
    expect(decodeValue(encodeValue(foreign))).toStrictEqual(expected)
    const enc = new PatchEncoder()
    expect(new PatchDecoder().decodeState(enc.reset(foreign))).toStrictEqual(expected)
    expect(new PatchDecoder().decodeState(enc.snapshot(foreign))).toStrictEqual(expected)
    // a prototype chain that does not end at Object.prototype, here without a realm: by its keys
    const orphan = Object.create(Object.create(null)) as Record<string, number>
    orphan["k"] = 1
    expect(decodeValue(encodeValue(orphan))).toStrictEqual({ k: 1 })
  })

  test("where SharedArrayBuffer does not exist (no cross-origin isolation), nothing is one", async () => {
    const foreignShared = runInNewContext("new SharedArrayBuffer(2)")
    vi.stubGlobal("SharedArrayBuffer", undefined)
    vi.resetModules()
    try {
      const { TypeRegistry: Registry } = await import("../src/schema/types")
      const { K_MAP: map, K_BINARY: binary } = await import("../src/schema/types")
      const registry = Registry.from({})
      expect(registry.classify(foreignShared)).toBe(map)
      expect(registry.classify(new Uint8Array(1))).toBe(binary)
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })
})

describe("Date and binary values are read through the intrinsic getters", () => {
  class LyingDate extends Date { override getTime (): number { return 42 } }
  class LyingBytes extends Uint8Array { override get buffer (): ArrayBuffer { return new Uint8Array([9, 9, 9, 9]).buffer } }
  class LyingLength extends Uint8Array {
    override get byteLength (): number { return 1 }
    override get byteOffset (): number { return 1 }
  }
  // DataView's generic construct signature cannot be extended directly in TypeScript
  const View: new (b: ArrayBuffer, offset: number, length: number) => DataView = DataView
  class LyingView extends View {
    override get byteOffset (): number { return 0 }
    override get byteLength (): number { return 4 }
  }
  const own = new Date(5)
  own.getTime = () => 42
  const cases: Array<[string, () => unknown, unknown]> = [
    ["a Date with an own getTime", () => own, new Date(5)],
    ["a Date subclass with another getTime", () => new LyingDate(5), new Date(5)],
    ["a Uint8Array subclass with another buffer", () => new LyingBytes([1, 2]), new Uint8Array([1, 2])],
    ["a Uint8Array subclass with another byteLength and byteOffset", () => new LyingLength([1, 2, 3]), new Uint8Array([1, 2, 3])],
    ["a DataView subclass with another offset and length", () => new LyingView(new Uint8Array([7, 8, 9, 10]).buffer, 1, 2), new Uint8Array([8, 9])],
  ]

  test.each(cases)("%s: reset, snapshot, patches and values", (_, make, expected) => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    expect(dec.decodeState(enc.reset({ v: make() }))).toStrictEqual({ v: expected })
    expect(new PatchDecoder().decodeState(enc.snapshot({ v: make() }))).toStrictEqual({ v: expected })
    expect(dec.decode(enc.encode({ op: "replace", path: "/v", value: make(), oldValue: make() })))
      .toStrictEqual([{ op: "replace", path: "/v", value: expected, oldValue: expected }])
    expect(decodeValue(encodeValue(make()))).toStrictEqual(expected)
  })

  test("a real Date whose prototype is Object.prototype or null is a plain object, as in JSON.stringify", () => {
    for (const proto of [Object.prototype, null]) {
      const d = Object.setPrototypeOf(new Date(5), proto) as object
      expect(JSON.stringify({ d })).toBe('{"d":{}}')
      expect(decodeValue(encodeValue({ d }))).toStrictEqual({ d: {} })
      expect(new PatchDecoder().decodeState(new PatchEncoder().reset({ d }))).toStrictEqual({ d: {} })
    }
  })
})

describe("short strings decode invalid UTF-8 exactly as TextDecoder", () => {
  const td = new TextDecoder()
  test("byte strings of any length", () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 40 }), (b) => {
      expect(decodeValue(new Uint8Array([0xc4, b.length, ...b]))).toBe(td.decode(b))
    }), fcParams(3000))
  })

  test("fixstr: the bytes of a string of n units", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 1, maxLength: 31 }), (b) => {
      const s = td.decode(b)
      if (s.length > 31) { return }
      expect(decodeValue(new Uint8Array([0x80 | s.length, ...b]))).toBe(s)
    }), fcParams(3000))
  })

  test("overlong, surrogate and out-of-range sequences", () => {
    expect(decodeValue(bytes("c4 02 c3 41"))).toBe("�A")
    expect(decodeValue(bytes("c4 04 f0 80 80 80"))).toBe("����")
    expect(decodeValue(bytes("c4 03 ed a0 80"))).toBe(td.decode(bytes("eda080")))
    expect(decodeValue(bytes("c4 04 f4 90 80 80"))).toBe(td.decode(bytes("f4908080")))
    expect(() => decodeValue(bytes("81 c3 41"))).toThrow("1 trailing byte")
  })
})

describe("lone surrogates", () => {
  test("map keys with a lone surrogate are rejected", () => {
    errorOf(() => new PatchEncoder().reset({ m: { "\ud800": 1 } }), "UNSUPPORTED")
    const enc = new PatchEncoder()
    enc.reset({ m: {} })
    errorOf(() => enc.encode({ op: "add", path: "/m/\udc00", value: 1 }), "UNSUPPORTED")
    errorOf(() => enc.encodeValue({ "a\ud800b": 1 }), "UNSUPPORTED")
    errorOf(() => enc.encode({ op: "add", path: "/m/a", value: { "\ud83d": 1 } }), "UNSUPPORTED")
    expect(new PatchDecoder().decodeState(new PatchEncoder().reset({ "😀": { "a😀": 1 } }))).toStrictEqual({ "😀": { "a😀": 1 } })
  })

  test("pooled strings do not pair across items: reset clients and patch clients agree", () => {
    const value = { a: "x\ud800", b: "\udc00y", c: ["\ud800", "\udc00"] }
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({}))
    const viaPatch = dec.decode(enc.encode({ op: "add", path: "/v", value }))[0]
    const viaSnapshot = new PatchDecoder().decodeState(new PatchEncoder().reset({ v: value }))
    expect(viaSnapshot).toStrictEqual({ v: (viaPatch as { value: unknown }).value })
    expect(viaSnapshot).toStrictEqual({ v: { a: "x�", b: "�y", c: ["�", "�"] } })
    expect(new PatchDecoder().decodeState(enc.snapshot({ v: value }))).toStrictEqual(viaSnapshot)
  })
})
