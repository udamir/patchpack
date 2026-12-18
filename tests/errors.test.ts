import { describe, test, expect } from "vite-plus/test"
import { runInNewContext } from "node:vm"
import { buildSync } from "esbuild"
import { options } from "../scripts/build-browser.mjs"

import { PatchEncoder, PatchDecoder, PatchpackError, encodeValue, decodeValue } from "../src/index"
import { bytes, hex, errorOf } from "./helpers"

// Error codes: which code each failure gets.
// Regression tests, named by the behaviour they pin.

describe("error codes", () => {
  test("a decoder without a session: POISONED, as the encoder", () => {
    const dec = new PatchDecoder()
    expect(errorOf(() => dec.decode(bytes("20 00 05")), "POISONED").message).toBe("Cannot decode patch: no session (decode a snapshot first)")
    errorOf(() => dec.decode(new Uint8Array(0)), "POISONED")
    errorOf(() => new PatchEncoder().encode({ op: "add", path: "/a", value: 1 }), "POISONED")
  })

  test("a batch that fails after its first op: the op's code, and the encoder is poisoned", () => {
    const enc = new PatchEncoder()
    enc.reset({ a: 1, l: [] })
    errorOf(() => enc.encode([{ op: "replace", path: "/a", value: 2 }, { op: "remove", path: "/nope" }]), "BAD_PATH")
    errorOf(() => enc.encode({ op: "replace", path: "/a", value: 3 }), "POISONED")
    // a single op that fails while resolving its path changes nothing
    enc.reset({ a: 1 })
    errorOf(() => enc.encode({ op: "remove", path: "/nope" }), "BAD_PATH")
    expect(hex(enc.encode({ op: "replace", path: "/a", value: 3 }))).toBe("200003")
  })

  test("valid ops on a client that missed a message: OUT_OF_SYNC", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [1], m: { a: 1 }, t: {} }))
    enc.encode({ op: "add", path: "/l/-", value: 2 }) // missed
    errorOf(() => dec.decode(enc.encode({ op: "remove", path: "/l/1" })), "OUT_OF_SYNC") // index >= length
    dec.decodeState(enc.snapshot({ l: [1], m: { a: 1 }, t: {} }))
    enc.encode({ op: "remove", path: "/m/a" }) // missed: slot 0 of m is a hole on the server
    errorOf(() => dec.decode(enc.encode({ op: "remove", path: "/m/a" })), "BAD_PATH")
    errorOf(() => dec.decode(bytes("42 02")), "OUT_OF_SYNC") // remove slot 2 of m (node 2): missing
    errorOf(() => dec.decode(bytes("60 01 03 05")), "OUT_OF_SYNC") // a new key in the array l
    errorOf(() => dec.decode(bytes("60 02 0b 05")), "OUT_OF_SYNC") // a dead key-table entry
  })

  test("SAME_PARENT on the first op is MALFORMED", () => {
    const dec = new PatchDecoder()
    dec.decodeState(new PatchEncoder().reset({ a: 1 }))
    errorOf(() => dec.decode(bytes("30 05")), "MALFORMED")
  })

  test("trailing bytes are MALFORMED; an unknown node or type is OUT_OF_SYNC; an index past the end is BAD_PATH", () => {
    expect(errorOf(() => decodeValue(bytes("01 02")), "MALFORMED").message).toBe("Cannot decode value: 1 trailing byte")
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [1] }))
    expect(errorOf(() => dec.decode(bytes("20 05 01")), "OUT_OF_SYNC").message).toContain("unknown node 5")
    dec.decodeState(enc.reset({ l: [1] }))
    expect(errorOf(() => decodeValue(bytes("a3")), "OUT_OF_SYNC").message).toContain("unknown type 3")
    expect(errorOf(() => enc.encode({ op: "replace", path: "/l/5", value: 1 }), "BAD_PATH").message).toContain("array index out of range")
  })
})

describe("objects that change while they are encoded", () => {
  test("a getter that deletes a later key", () => {
    const value = () => {
      const o: Record<string, unknown> = {}
      Object.defineProperty(o, "a", { enumerable: true, configurable: true, get () { delete o["b"]; return 1 } })
      o["b"] = 2
      return { m: o }
    }
    errorOf(() => new PatchEncoder().reset(value()), "UNSUPPORTED")
    errorOf(() => encodeValue(value()), "UNSUPPORTED")
  })

  test("a toJSON getter that stops being a function after k reads: the toJSON result or the object's keys, never a raw TypeError", () => {
    // JSON.stringify reads toJSON once: a function is called, anything else leaves the object encoded by its keys.
    // The encoder may read it more than once (to classify, then to call it): every k gives one of the two, or a
    // PatchpackError (a snapshot that no longer matches the schema)
    const flipping = (k: number): object => {
      let n = 0
      const o = {}
      Object.defineProperty(o, "toJSON", { enumerable: true, get () { return n++ < k ? () => 1 : 5 } })
      return o
    }
    const consistent = (v: unknown): void => { expect([1, { toJSON: 5 }]).toContainEqual(v) }
    const outcome = (f: () => void): void => {
      try {
        f()
      } catch (e) {
        expect(e).toBeInstanceOf(PatchpackError)
      }
    }
    for (let k = 1; k <= 4; k++) {
      outcome(() => consistent(decodeValue<{ v: unknown }>(encodeValue({ v: flipping(k) })).v))
      outcome(() => consistent(new PatchDecoder().decodeState<{ v: unknown }>(new PatchEncoder().reset({ v: flipping(k) })).v))
      outcome(() => {
        const e = new PatchEncoder()
        e.reset({ v: 1 })
        consistent(new PatchDecoder().decodeState<{ v: unknown }>(e.snapshot({ v: flipping(k) })).v)
      })
      outcome(() => {
        const e = new PatchEncoder()
        const d = new PatchDecoder()
        d.decodeState(e.reset({ v: 0 }))
        const [p] = d.decode(e.encode({ op: "replace", path: "/v", value: 1, oldValue: flipping(k) }))
        consistent(p!.op === "replace" ? p!.oldValue : undefined)
      })
    }
  })
})

describe("errors with a frozen Error.prototype (--frozen-intrinsics, SES lockdown)", () => {
  test("are the PatchpackError with its code, name and stack, not a TypeError", () => {
    // the browser bundle in a realm whose intrinsics are frozen before it loads
    const context: any = { TextEncoder, TextDecoder, crypto }
    runInNewContext("Object.freeze(Error.prototype); Object.freeze(Object.prototype)", context)
    runInNewContext(buildSync({ ...options(false), write: false }).outputFiles![0]!.text, context)
    const { PatchDecoder: Decoder, PatchpackError: ErrorClass } = context.patchpack
    let error: any
    try {
      new Decoder().decode(runInNewContext("new Uint8Array([1])", context))
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ErrorClass)
    expect(error).toBeInstanceOf(runInNewContext("Error", context))
    expect(error.code).toBe("POISONED")
    expect(error.name).toBe("PatchpackError")
    expect(String(error.stack)).toMatch(/^PatchpackError: Cannot decode patch: no session/)
  })

  test("the name is the prototype's, as for built-in errors", () => {
    const e = errorOf(() => new PatchDecoder().decode(new Uint8Array([1])), "POISONED")
    expect(e.name).toBe("PatchpackError")
    expect(Object.keys(e)).toStrictEqual(["code"])
    expect(String(e)).toMatch(/^PatchpackError: /)
    // as Error.prototype.name: not enumerable (a for…in or a spread of an error does not show it)
    expect(Object.getOwnPropertyDescriptor(PatchpackError.prototype, "name")).toStrictEqual({ value: "PatchpackError", writable: true, enumerable: false, configurable: true })
    const listed: string[] = []
    for (const k in e) { listed.push(k) }
    expect(listed).toStrictEqual(["code"])
  })
})
