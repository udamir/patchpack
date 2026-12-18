import { describe, test, expect } from "vite-plus/test"

import { PatchEncoder, PatchDecoder, PatchPack, encodeValue, decodeValue, type EncoderOptions, type DecoderOptions } from "../src/index"
import { SCAN_PROPS } from "../src/limits"
import { bytes, errorOf, expectSameStats, internals } from "./helpers"

// Validation of options.
// Regression tests, named by the behaviour they pin.

describe("options", () => {
  test("maxKeys and maxArrayLength must be integers in [0, 2^32)", () => {
    for (const bad of [1.5, -1, NaN, Infinity, 2 ** 32, "3" as unknown as number]) {
      expect(errorOf(() => new PatchEncoder({ maxKeys: bad }), "INVALID_OPTION").message).toContain("maxKeys")
      expect(errorOf(() => new PatchEncoder({ maxArrayLength: bad }), "INVALID_OPTION").message).toContain("maxArrayLength")
    }
    const enc = new PatchEncoder({ maxKeys: 2 ** 32 - 1 })
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: 1 }))
    expect(dec.decode(enc.encode({ op: "add", path: "/c", value: { a: 1 } }))).toStrictEqual([{ op: "add", path: "/c", value: { a: 1 } }])
    expectSameStats(dec, enc)
  })

  test("other options", () => {
    errorOf(() => new PatchEncoder({ strings: ["a", 1 as unknown as string] }), "INVALID_OPTION")
    errorOf(() => new PatchDecoder({ strings: "ab" as unknown as string[] }), "INVALID_OPTION")
    errorOf(() => new PatchEncoder({ types: { T: 5 as unknown as string[] } }), "INVALID_OPTION")
    errorOf(() => new PatchEncoder({ types: 5 as unknown as Record<string, string[]> }), "INVALID_OPTION")
    errorOf(() => new PatchEncoder({ types: { T: ["a", "a"] } }), "INVALID_OPTION")
    errorOf(() => new PatchEncoder({ types: { T: ["\ud800"] } }), "INVALID_OPTION")
    errorOf(() => new PatchEncoder({ types: { ["\udc00"]: ["a"] } }), "INVALID_OPTION")
    errorOf(() => new PatchEncoder({ types: { T: [1 as unknown as string] } }), "INVALID_OPTION")
  })

  test("maxArrayLength applies to creation, growth by add, snapshots and detached values", () => {
    const enc = new PatchEncoder({ maxArrayLength: 2 })
    enc.reset({ l: [1, 2], m: [1] })
    errorOf(() => enc.encode({ op: "add", path: "/l/-", value: 3 }), "LIMIT")
    errorOf(() => enc.encode({ op: "add", path: "/l/0", value: 3 }), "LIMIT")
    enc.encode({ op: "add", path: "/m/-", value: 2 }) // exactly the maximum
    expect(new PatchDecoder().decodeState(enc.snapshot({ l: [1, 2], m: [1, 2] }))).toStrictEqual({ l: [1, 2], m: [1, 2] })
    errorOf(() => enc.encodeValue([1, 2, 3]), "LIMIT")
    // inside a value the error comes half-way through the change: the encoder needs a reset
    errorOf(() => enc.encode({ op: "add", path: "/x", value: [1, 2, 3] }), "LIMIT")
    errorOf(() => enc.snapshot({ l: [1, 2], m: [1, 2] }), "POISONED")
    const small = new PatchEncoder({ maxArrayLength: 2 })
    errorOf(() => small.reset({ l: [1, 2, 3] }), "LIMIT")
  })
})

describe("option validation", () => {
  test("codegen is true, false or \"auto\"; sessionCheck a boolean; options an object", () => {
    for (const codegen of ["off", 0, 1, null, "true"]) {
      errorOf(() => new PatchEncoder({ codegen } as unknown as EncoderOptions), "INVALID_OPTION")
      errorOf(() => new PatchDecoder({ codegen } as unknown as EncoderOptions), "INVALID_OPTION")
    }
    for (const sessionCheck of ["yes", 1, null]) {
      expect(errorOf(() => new PatchEncoder({ sessionCheck } as unknown as EncoderOptions), "INVALID_OPTION").message).toContain("sessionCheck")
    }
    for (const options of [null, 5, "x"]) {
      expect(errorOf(() => new PatchEncoder(options as unknown as EncoderOptions), "INVALID_OPTION").message).toBe("Invalid options: an object expected")
      errorOf(() => new PatchDecoder(options as unknown as EncoderOptions), "INVALID_OPTION")
      errorOf(() => encodeValue(1, options as unknown as EncoderOptions), "INVALID_OPTION")
      errorOf(() => decodeValue(bytes("01"), options as unknown as EncoderOptions), "INVALID_OPTION")
    }
    errorOf(() => new PatchEncoder({ types: [["a", "b"]] as unknown as Record<string, string[]> }), "INVALID_OPTION")
    errorOf(() => new PatchDecoder({ strings: ["a", 1 as unknown as string] }), "INVALID_OPTION")
    expect(internals(new PatchEncoder({ sessionCheck: false, codegen: "auto" })).sessionCheck).toBe(false)
  })

  test("duplicate props are found in wide types too", () => {
    const wide = Array.from({ length: SCAN_PROPS + 4 }, (_, i) => "p" + i)
    errorOf(() => new PatchEncoder({ types: { W: [...wide, "p3"] } }), "INVALID_OPTION")
    expect(() => new PatchEncoder({ types: { W: wide } })).not.toThrow()
  })
})

describe("option names and values", () => {
  test("a class type whose constructor needs arguments is INVALID_OPTION", () => {
    class NeedsArgs { public x: number; constructor (a: { y: number }) { this.x = a.y } }
    class ThrowsString { constructor () { throw "no" } }
    expect(errorOf(() => new PatchEncoder({ types: { NeedsArgs } }), "INVALID_OPTION").message).toContain("must be constructible with no arguments")
    expect(errorOf(() => new PatchDecoder({ types: { ThrowsString } }), "INVALID_OPTION").message).toContain("threw: no")
    errorOf(() => new PatchPack({ NeedsArgs }), "INVALID_OPTION")
  })

  test("a type that is a function but not a constructor is INVALID_OPTION naming the type, not a local variable", () => {
    const arrow = (() => ({})) as unknown as new () => object
    expect(errorOf(() => new PatchEncoder({ types: { A: arrow } }), "INVALID_OPTION").message)
      .toBe('Invalid option types: type "A" must be an array of prop names or a class (arrow is not a constructor)')
    const anonymous = [() => ({})][0] as unknown as new () => object
    expect(errorOf(() => new PatchDecoder({ types: { B: anonymous } }), "INVALID_OPTION").message).toContain("(B is not a constructor)")
    class Thrower { constructor () { throw new Error("boom") } }
    expect(errorOf(() => new PatchEncoder({ types: { T: Thrower } }), "INVALID_OPTION").message).toContain("(new Thrower() threw: boom)")
    const anonymousClass = [class { constructor () { throw new Error("boom") } }][0]!
    expect(errorOf(() => new PatchEncoder({ types: { U: anonymousClass } }), "INVALID_OPTION").message).toContain("(new U() threw: boom)")
  })

  test("a class type whose name is not a string (a static name) is INVALID_OPTION, when the types are checked", () => {
    for (const name of [42, undefined, { toString: () => "N" }]) {
      class K { public a = 1 }
      Object.defineProperty(K, "name", { value: name })
      expect(errorOf(() => new PatchEncoder({ types: { K } }), "INVALID_OPTION").message)
        .toBe(`Invalid option types: class type "K" must have a string name (its name is ${typeof name})`)
      errorOf(() => new PatchDecoder({ types: { K } }), "INVALID_OPTION")
      errorOf(() => encodeValue(new K(), { types: { K } }), "INVALID_OPTION")
      const pp = new PatchPack({ K })
      errorOf(() => pp.encodeState({ k: new K() }), "INVALID_OPTION")
    }
  })

  test("types: null is INVALID_OPTION, as strings: null", () => {
    const nul = null as unknown as undefined
    errorOf(() => new PatchEncoder({ types: nul }), "INVALID_OPTION")
    errorOf(() => new PatchDecoder({ types: nul }), "INVALID_OPTION")
    errorOf(() => encodeValue(1, { types: nul }), "INVALID_OPTION")
    errorOf(() => new PatchPack(nul), "INVALID_OPTION")
    errorOf(() => new PatchEncoder({ strings: nul }), "INVALID_OPTION")
  })

  test("only own enumerable option names are read and checked: inherited ones are ignored", () => {
    // an inherited known name is not read (it was: maxKeys -1 threw), an inherited unknown one not checked
    const enc = new PatchEncoder(Object.create({ maxKeys: -1, sesionCheck: true }) as EncoderOptions)
    expect(internals(enc).maxKeys).toBe(4096)
    const reset = Object.create({ types: false }) as { types?: boolean }
    const declared = new PatchEncoder({ types: { T: ["a"] } })
    expect(declared.reset({ a: 1 }, reset)).toStrictEqual(declared.reset({ a: 1 }))
    // each option is read once
    let reads = 0
    const counted = { get maxKeys () { reads++; return 5 } }
    expect(internals(new PatchEncoder(counted)).maxKeys).toBe(5)
    expect(reads).toBe(1)
  })

  test("a polluted Object.prototype does not reach the options (an enumerable or a non-enumerable maxKeys)", () => {
    const proto = Object.prototype as Record<string, unknown>
    for (const enumerable of [true, false]) {
      Object.defineProperty(proto, "maxKeys", { value: 7, enumerable, configurable: true, writable: true })
      Object.defineProperty(proto, "codegen", { value: "yes", enumerable, configurable: true, writable: true })
      try {
        for (const options of [undefined, {}]) {
          expect(internals(new PatchEncoder(options)).maxKeys).toBe(4096)
          new PatchDecoder(options)
        }
      } finally {
        delete proto["maxKeys"]
        delete proto["codegen"]
      }
    }
  })

  test("the types record: only its own enumerable keys are types (an inherited or polluted key is not)", () => {
    const types = Object.create({ Inherited: ["x"] }) as Record<string, string[]>
    types["T"] = ["a"]
    expect(new PatchEncoder({ types }).stats.types).toBe(1)
    const proto = Object.prototype as Record<string, unknown>
    proto["Polluted"] = ["p"]
    try {
      expect(new PatchEncoder({ types: { T: ["a"] } }).stats.types).toBe(1)
      expect(new PatchDecoder({ types: { T: ["a"] } }).stats.types).toBe(1)
      expect(new PatchPack({ T: ["a"] }).encodeState({ p: 1 })).toStrictEqual(new PatchEncoder({ types: { T: ["a"] } }).reset({ p: 1 }))
    } finally {
      delete proto["Polluted"]
    }
  })

  test("strings and type props are copied before they are checked: each item read once, species ignored, holes invalid", () => {
    let reads = 0
    const flipping = ["on"]
    Object.defineProperty(flipping, 0, { get () { return reads++ === 0 ? "on" : 42 }, enumerable: true })
    const enc = new PatchEncoder({ strings: flipping })
    expect(new PatchDecoder().decodeState(enc.reset({ a: "on" }))).toStrictEqual({ a: "on" })
    expect(reads).toBe(1)
    reads = 0
    expect(internals(new PatchDecoder({ strings: flipping })).ownStrings).toStrictEqual(["on"])
    // a species that is not an array
    const species = <T>(a: T[]): T[] => {
      Object.defineProperty(a, "constructor", { value: { [Symbol.species]: function () { return { length: 1, 0: "x" } } } })
      return a
    }
    expect(internals(new PatchEncoder({ strings: species(["on"]) })).strings).toStrictEqual(["on"])
    expect(new PatchEncoder({ types: { T: species(["a"]) } }).reset({ a: 1 })).toStrictEqual(new PatchEncoder({ types: { T: ["a"] } }).reset({ a: 1 }))
    // holes are undefined, not skipped
    errorOf(() => new PatchEncoder({ strings: [, "a"] as string[] }), "INVALID_OPTION")
    errorOf(() => new PatchEncoder({ types: { T: [, "a"] as string[] } }), "INVALID_OPTION")
    errorOf(() => decodeValue(encodeValue(1), { strings: [, "a"] as string[] }), "INVALID_OPTION")
  })

  test("reset and snapshot options { types: undefined } give the default bytes (types included)", () => {
    const enc = new PatchEncoder({ types: { T: ["a", "b"] }, strings: ["on"] })
    const state = { t: { a: 1, b: "on" } }
    const bytesOf = enc.reset(state).slice()
    expect(enc.reset(state, { types: undefined })).toStrictEqual(bytesOf)
    expect(enc.reset(state, {})).toStrictEqual(bytesOf)
    expect(enc.snapshot(state, { types: undefined })).toStrictEqual(enc.snapshot(state))
    expect(enc.reset(state, { types: false }).length).toBeLessThan(bytesOf.length)
  })

  test("unknown option names are INVALID_OPTION everywhere", () => {
    const misspelled = { sesionCheck: true } as unknown as EncoderOptions
    expect(errorOf(() => new PatchEncoder(misspelled), "INVALID_OPTION").message).toContain('unknown option "sesionCheck"')
    errorOf(() => new PatchDecoder({ maxKeys: 5 } as unknown as EncoderOptions), "INVALID_OPTION")
    errorOf(() => new PatchDecoder(misspelled), "INVALID_OPTION")
    errorOf(() => encodeValue(1, { codegen: false } as unknown as EncoderOptions), "INVALID_OPTION")
    errorOf(() => decodeValue(bytes("01"), { typos: {} } as unknown as EncoderOptions), "INVALID_OPTION")
    const enc = new PatchEncoder()
    errorOf(() => enc.reset({ a: 1 }, { type: false } as unknown as { types: boolean }), "INVALID_OPTION")
    errorOf(() => enc.reset({ a: 1 }, { types: "no" } as unknown as { types: boolean }), "INVALID_OPTION")
    errorOf(() => enc.reset({ a: 1 }, null as unknown as { types: boolean }), "INVALID_OPTION")
    // nothing changed: the encoder has no session yet
    errorOf(() => enc.encode({ op: "replace", path: "/a", value: 2 }), "POISONED")
    enc.reset({ a: 1 }, { types: undefined })
    errorOf(() => enc.snapshot({ a: 1 }, { typs: false } as unknown as { types: boolean }), "INVALID_OPTION")
    // a failed option check leaves the session healthy
    expect(new PatchDecoder().decodeState(enc.snapshot({ a: 1 }, { types: true }))).toStrictEqual({ a: 1 })
    expect(enc.encode({ op: "replace", path: "/a", value: 2 })).toStrictEqual(bytes("20 00 02"))
    // inherited keys are not options
    expect(new PatchEncoder(Object.create({ bogus: 1 }) as EncoderOptions).stats.types).toBe(0)
  })

  test("a value options object is read once, at its first use: its encoder and decoder share the types and strings then read", () => {
    const reads = { types: 0, strings: 0 }
    let types: Record<string, string[]> = { A: ["x", "y"] }
    const opts = {
      get types () { reads.types++; return types },
      get strings () { reads.strings++; return ["on"] },
    }
    const bytesA = encodeValue({ x: 1, y: "on" }, opts)
    for (let i = 0; i < 3; i++) {
      expect(decodeValue(bytesA, opts)).toStrictEqual({ x: 1, y: "on" })
      expect(encodeValue({ x: 1, y: "on" }, opts)).toStrictEqual(bytesA)
    }
    expect(reads).toStrictEqual({ types: 1, strings: 1 })
    // a later change of the object does not reach its codecs (create a new options object instead)
    types = { B: ["p", "q"] }
    const other: { types: Record<string, string[]> } = { types: { A: ["x", "y"] } }
    expect(decodeValue(new Uint8Array([0]), other)).toBe(0)
    other.types = { B: ["p", "q"] }
    const bytesB = encodeValue({ p: "secret", q: 2 }, other)
    expect(decodeValue(bytesB, other)).toStrictEqual({ p: "secret", q: 2 })
    expect(decodeValue(bytesB, { types: { B: ["p", "q"] } })).toStrictEqual({ p: "secret", q: 2 })
  })

  test("a constructor reads each option once: types and strings of an encoder and a decoder", () => {
    for (const create of [(o: EncoderOptions) => new PatchEncoder(o), (o: EncoderOptions) => new PatchDecoder(o as DecoderOptions)]) {
      const reads = { types: 0, strings: 0 }
      const opts = {
        get types () { reads.types++; return { A: ["x", "y"] } },
        get strings () { reads.strings++; return ["on"] },
      }
      expect(create(opts).stats.types).toBe(1)
      expect(reads).toStrictEqual({ types: 1, strings: 1 })
    }
  })

  test("a PatchPack's codecs share one registry: its types are validated once, one TypeInfo per type", () => {
    const pp = new PatchPack({ A: ["x", "y"] })
    const state = { a: { x: 1, y: 2 } }
    pp.decodeState(pp.encodeState(state))
    pp.decode(pp.encode(state))
    pp.decodePatch(pp.encodePatch({ op: "replace", path: "/a/x", value: 3 }))
    const registry = internals(pp).registry
    const types = registry.types
    expect(types).toHaveLength(1)
    const { encoder, decoder, valueEncoder, valueDecoder } = internals(pp)
    for (const e of [encoder, valueEncoder]) {
      expect(internals(e).registry).toBe(registry)
      expect(internals(e).types).toBe(types)
    }
    for (const d of [decoder, valueDecoder]) { expect(internals(d).ownTypes).toBe(types) }
    // validated once: later codecs do not replace the types
    pp.encodeState(state)
    expect(internals(pp).registry.types).toBe(types)
  })

  test("PatchPack checks its types at the first encode or decode, not when it is created", () => {
    const invalid = new PatchPack({ T: ["a", "a"] })
    expect(errorOf(() => invalid.encodeState({}), "INVALID_OPTION").message).toContain("declared twice")
    errorOf(() => new PatchPack({ T: ["a", "a"] }).decodeState(bytes("f0 00 05")), "INVALID_OPTION")
    errorOf(() => new PatchPack({ T: ["a", "a"] }).encode(1), "INVALID_OPTION")
    // 0.4 took includeTypes by truthiness
    const pp = new PatchPack({ T: ["a"] })
    expect(pp.encodeState({ t: { a: 1 } }, 0 as unknown as boolean).length).toBeLessThan(pp.encodeState({ t: { a: 1 } }).length)
  })
})
