import { describe, expect, test } from "vite-plus/test"
import { applyDecodedPatches, decodeValue, encodeValue, PatchDecoder, PatchEncoder, type JsonPatch } from "../src/index"
import { errorOf } from "./helpers"

describe("late snapshots", () => {
  test.each(["toString", "constructor"])("an inherited %s cannot hide an unknown key", (key) => {
    const enc = new PatchEncoder()
    enc.reset({ [key]: undefined })
    errorOf(() => enc.snapshot({ actual: 42 }), "OUT_OF_SYNC")
    expect(new PatchDecoder().decodeState(enc.snapshot({}))).toStrictEqual({})
  })

  test("a non-enumerable map property is absent in both a reset and a late snapshot", () => {
    const state = Object.defineProperty({}, "x", { value: 2 })
    const enc = new PatchEncoder()
    enc.reset({ x: 1 })
    errorOf(() => enc.snapshot(state), "OUT_OF_SYNC")
    enc.reset({ x: undefined })
    expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual(new PatchDecoder().decodeState(enc.reset(state)))
  })
})

test.each(["reset", "snapshot"] as const)("%s guards option getters before they can change the session", (method) => {
  const enc = new PatchEncoder()
  const dec = new PatchDecoder()
  dec.decodeState(enc.reset({ a: 1 }))
  const options = { get types () { enc.reset({ b: 2 }); return true } }
  errorOf(() => enc[method]({ a: 2 }, options), "REENTRANT")
  expect(dec.decode(enc.encode({ op: "replace", path: "/a", value: 3 }))).toStrictEqual([{ op: "replace", path: "/a", value: 3 }])
})

test.each([false, true])("a scalar-root session accepts empty batches (sessionCheck %s)", (sessionCheck) => {
  const enc = new PatchEncoder({ sessionCheck })
  const dec = new PatchDecoder()
  dec.decodeState(enc.reset(1))
  const message = enc.encode([])
  expect(message).toHaveLength(sessionCheck ? 1 : 0)
  expect(dec.decode(message)).toStrictEqual([])
  errorOf(() => enc.encode({ op: "add", path: "/x", value: 1 }), "BAD_PATH")
})

describe("buffer transfers", () => {
  const transfer = (bytes: Uint8Array<ArrayBuffer>): Uint8Array => structuredClone(bytes, { transfer: [bytes.buffer] })

  test("a transferred chunk leaves the writer reusable by the same and other encoders", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: 1 }))
    const retained = enc.encodeValue("retained")
    const patch = enc.encode({ op: "replace", path: "/a", value: 2 })
    expect(dec.decode(transfer(patch))).toStrictEqual([{ op: "replace", path: "/a", value: 2 }])
    expect(retained.byteLength).toBe(0)
    expect(dec.decode(enc.encode({ op: "replace", path: "/a", value: 3 }))).toStrictEqual([{ op: "replace", path: "/a", value: 3 }])
    expect(decodeValue(new PatchEncoder().encodeValue("other"))).toBe("other")
    expect(transfer(enc.encode([]))).toHaveLength(0)
    expect(decodeValue(enc.encodeValue("after empty"))).toBe("after empty")
  })

  test("detaching a chunk during a write reports an error and allows recovery", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: 1 }))
    const previous = enc.encodeValue("previous")
    const patch = { op: "replace", path: "/a", value: { toJSON () { transfer(previous); return 2 } } } as const
    errorOf(() => enc.encode(patch), "UNSUPPORTED")
    errorOf(() => enc.encode([]), "POISONED")
    dec.decodeState(enc.reset({ a: 1 }))
    expect(dec.decode(enc.encode({ op: "replace", path: "/a", value: 2 }))).toStrictEqual([{ op: "replace", path: "/a", value: 2 }])
  })

  test("detaching after the last write still fails before returning a message", () => {
    const enc = new PatchEncoder()
    enc.reset({ a: 1 })
    const previous = enc.encodeValue("previous")
    let lengthReads = 0
    const batch = new Proxy<JsonPatch[]>([{ op: "replace", path: "/a", value: 2 }], {
      get (target, key, receiver) {
        if (key === "length" && ++lengthReads === 2) { transfer(previous) }
        return Reflect.get(target, key, receiver)
      },
    })
    errorOf(() => enc.encode(batch), "UNSUPPORTED")
    expect(decodeValue(enc.encodeValue("next"))).toBe("next")
  })
})

describe("value normalization", () => {
  test.each([undefined, { Value: ["a", "toJSON"] }])("uses the first function returned by an own toJSON getter (%o)", (types) => {
    const enc = new PatchEncoder({ types })
    const dec = new PatchDecoder({ types })
    const take = (operation: (value: object) => unknown, expected: unknown): void => {
      let reads = 0
      const value = { a: 0, get toJSON () { const result = ++reads; return () => result } }
      expect(operation(value)).toStrictEqual(expected)
      expect(reads).toBe(1)
    }
    take((value) => dec.decodeValue(enc.encodeValue(value)), 1)
    take((value) => dec.decodeState(enc.reset({ x: value })), { x: 1 })
    take((value) => new PatchDecoder().decodeState(enc.snapshot({ x: value })), { x: 1 })
    take((value) => dec.decode(enc.encode({ op: "replace", path: "/x", value })), [{ op: "replace", path: "/x", value: 1 }])
  })

  test("classifying a toJSON result does not probe its non-enumerable toJSON getter", () => {
    let reads = 0
    class Value {
      public a = 1
      constructor () {
        Object.defineProperty(this, "toJSON", { get: () => { reads++; return () => 2 } })
      }
    }
    const enc = new PatchEncoder({ types: { Value } })
    const dec = new PatchDecoder({ types: { Value } })
    const value = { toJSON: () => new Value() }
    expect(dec.decodeState(enc.reset(value))).toStrictEqual({ a: 1 })
    expect(dec.decodeState(enc.snapshot(value))).toStrictEqual({ a: 1 })
    expect(dec.decodeValue(enc.encodeValue(value))).toStrictEqual({ a: 1 })
    expect(reads).toBe(0)
  })

  test("declared strings are normalized in snapshots, patches and standalone values", () => {
    const options = { strings: ["\ud800", "\ufeff\udc00", "😀"] }
    const enc = new PatchEncoder(options)
    const full = new PatchDecoder()
    const local = new PatchDecoder(options)
    const value = ["\ufffd", "\ufeff\ufffd", "😀", "\ud800"]
    const expected = ["\ufffd", "\ufeff\ufffd", "😀", "\ufffd"]
    expect(full.decodeState(enc.reset(value))).toStrictEqual(expected)
    expect(local.decodeState(enc.snapshot(value, { types: false }))).toStrictEqual(expected)
    expect(local.decodeValue(enc.encodeValue(value))).toStrictEqual(expected)
    expect(decodeValue(encodeValue(value, options), options)).toStrictEqual(expected)
    const patch = enc.encode({ op: "replace", path: "/0", value: "\ufffd" })
    expect(full.decode(patch)).toStrictEqual(local.decode(patch))
  })
})

describe("applying decoded patches", () => {
  test("map and typed props omit undefined while arrays keep it, matching a late snapshot", () => {
    const enc = new PatchEncoder({ types: { P: ["typed"] } })
    const dec = new PatchDecoder()
    const state = dec.decodeState(enc.reset({ map: { x: 1 }, obj: { typed: 2 }, list: [0, 1, 2] }))
    const ops = [
      { op: "add", path: "/map/y", value: undefined },
      { op: "replace", path: "/map/x", value: undefined },
      { op: "replace", path: "/obj/typed", value: undefined, oldValue: 2 },
      { op: "add", path: "/list/-", value: undefined },
      { op: "replace", path: "/list/1", value: [undefined] },
      { op: "remove", path: "/list/0" },
      { op: "add", path: "/map/~1~0", value: true },
      { op: "remove", path: "/map/~1~0" },
    ] as const
    const decoded = dec.decode(enc.encode(ops))
    applyDecodedPatches(state, decoded)
    const expected = { map: {}, obj: {}, list: [[undefined], 2, undefined] }
    expect(state).toStrictEqual(expected)
    expect(new PatchDecoder().decodeState(enc.snapshot(expected))).toStrictEqual(expected)
  })

  test("a map key is defined as an own data property", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    const state = dec.decodeState<object>(enc.reset({}))
    const patches = dec.decode(enc.encode({ op: "add", path: "/__proto__", value: 1 }))
    applyDecodedPatches(state, patches)
    expect(Object.getOwnPropertyDescriptor(state, "__proto__")?.value).toBe(1)
    expect(Object.getPrototypeOf(state)).toBe(Object.prototype)
  })

  test("invalid paths and missing targets are rejected", () => {
    const state = { map: {}, list: [], nothing: null, number: 1 }
    for (const path of ["", "/~2/x", "/nothing/x/y", "/number/x/y", "/missing/x", "/map/~2", "/nothing/x", "/number/x", "/list/-", "/list/1"]) {
      errorOf(() => applyDecodedPatches(state, [{ op: "add", path, value: 1 }]), "BAD_PATH")
    }
    for (const path of ["/map/x", "/list/0"]) {
      errorOf(() => applyDecodedPatches(state, [{ op: "replace", path, value: 1 }]), "BAD_PATH")
    }
  })
})
