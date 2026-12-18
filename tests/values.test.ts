import { describe, test, expect } from "vite-plus/test"
import { runInNewContext } from "node:vm"
import { buildSync } from "esbuild"
import { fileURLToPath } from "node:url"

import { PatchEncoder, PatchDecoder, PatchPack, encodeValue, decodeValue } from "../src/index"
import { COMPILE_AFTER, MAX_SHAPES } from "../src/limits"
import { MAX_DEPTH } from "../src/codec/tags"
import { options } from "../scripts/build-browser.mjs"
import { hex, bytes, errorOf, internals } from "./helpers"

// Detached values (encodeValue, decodeValue, oldValue) and how objects are classified and read.
// Regression tests, named by the behaviour they pin.

describe("one classification rule for reset, snapshot and detached values", () => {
  class Reg { public x = 1; public y = 2 }
  class RegJ { public x = 1; public y = 2; toJSON () { return { x: 10 } } }
  class RegJs { public x = 1; toJSON () { return "s" } }
  class Unreg { public x = 1; public q = 2 }
  class UnregJ { public x = 1; toJSON () { return [this.x] } }
  class Getter { get x () { return 5 } }
  class SubDate extends Date {}
  class Self { public a = 1; toJSON () { return this } }
  const kinds: Record<string, () => unknown> = {
    plain: () => ({ x: 1 }),
    nullProto: () => Object.assign(Object.create(null), { x: 1, z: 2 }),
    nullProtoToJSON: () => Object.assign(Object.create(null), { toJSON: () => 7 }),
    ownToJSON: () => ({ a: 1, toJSON () { return { b: 2 } } }),
    reg: () => new Reg(),
    regToJSON: () => new RegJ(),
    regToJSONstring: () => new RegJs(),
    regExtraKey: () => Object.assign(new Reg(), { extra: 3 }),
    unreg: () => new Unreg(),
    unregToJSON: () => new UnregJ(),
    getterOnly: () => new Getter(),
    toJSONself: () => new Self(),
    toJSONchain: () => ({ toJSON: () => ({ toJSON: () => 1, v: 2 }) }),
    date: () => new Date(3),
    subDate: () => new SubDate(4),
    buffer: () => Buffer.from([1, 2]),
    dataView: () => new DataView(new ArrayBuffer(2)),
    map: () => new Map([["a", 1]]),
    boxedString: () => new String("ab"),
    ctorKey: () => ({ constructor: { a: 1 }, x: 1 }),
    ctorKeyDate: () => ({ constructor: Date, x: 1 }),
  }
  const json = (v: unknown) => JSON.stringify(v, (_k, x) => x instanceof Uint8Array ? [...x] : x)
  const isLeaf = (v: unknown) => v instanceof Date || ArrayBuffer.isView(v)

  test.each([true, false])("reset, snapshot and encodeValue agree, and match JSON.stringify (codegen %s)", (codegen) => {
    for (const [name, make] of Object.entries(kinds)) {
      const types = { Reg, RegJ, RegJs, P: ["x", "y"] }
      const mk = () => ({ v: make(), w: [make()] })
      const enc = new PatchEncoder({ types, codegen })
      const a = new PatchDecoder({ codegen }).decodeState(enc.reset(mk()))
      const b = new PatchDecoder({ codegen }).decodeState(enc.snapshot(mk()))
      const c = decodeValue(encodeValue(mk(), { types }), { types })
      expect(json(b), name).toBe(json(a))
      expect(json(c), name).toBe(json(a))
      // JSON.stringify unwraps boxed primitives; patchpack encodes them as objects (their own keys)
      if (!isLeaf(make()) && name !== "boxedString") { expect(json(a), name).toBe(JSON.stringify(mk())) }
    }
  })

  test("a registered class with toJSON is encoded as its toJSON result", () => {
    const enc = new PatchEncoder({ types: { RegJs } })
    const state = { id: new RegJs() }
    expect(new PatchDecoder().decodeState(enc.reset(state))).toStrictEqual({ id: "s" })
    expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual({ id: "s" })
  })
})

describe("re-entrancy through toJSON", () => {
  test("encodeValue inside reset and snapshot keeps the pooled mode", () => {
    const enc = new PatchEncoder()
    let side: Uint8Array | undefined
    const state = () => ({ a: "first", w: { toJSON () { side = enc.encodeValue({ k: "v" }); return "wrapped" } }, z: "last string" })
    expect(new PatchDecoder().decodeState(enc.reset(state()))).toStrictEqual({ a: "first", w: "wrapped", z: "last string" })
    expect(decodeValue(side!)).toStrictEqual({ k: "v" })
    expect(new PatchDecoder().decodeState(enc.snapshot(state()))).toStrictEqual({ a: "first", w: "wrapped", z: "last string" })
  })

  test("nested encodeValue calls on one encoder each get their own writer", () => {
    const enc = new PatchEncoder()
    enc.reset({})
    let middle: Uint8Array | undefined
    let inner: Uint8Array | undefined
    const deep = { toJSON () { return "inner" } }
    const mid = { m: { toJSON () { inner = enc.encodeValue(deep); return "after-inner-call-long-enough-string" } } }
    const msg = enc.encode({ op: "add", path: "/x", value: { toJSON () { middle = enc.encodeValue(mid); return 1 } } })
    expect(hex(msg)).toBe("6000047801")
    expect(decodeValue(middle!)).toStrictEqual({ m: "after-inner-call-long-enough-string" })
    expect(decodeValue(inner!)).toBe("inner")
  })

  test("binary inside binary through the global encodeValue", () => {
    class Node { constructor (public name: string, public child: Node | null) {} toJSON () { return { name: this.name, child: this.child ? encodeValue(this.child) : null } } }
    const top = decodeValue<any>(encodeValue(new Node("root", new Node("mid", new Node("leaf", null)))))
    const mid = decodeValue<any>(top.child)
    expect(mid.name).toBe("mid")
    expect(decodeValue(mid.child)).toStrictEqual({ name: "leaf", child: null })
  })

  test("an encode of another encoder inside encode, with an encodeValue inside it", () => {
    const A = new PatchEncoder()
    A.reset({})
    const B = new PatchEncoder()
    const decB = new PatchDecoder()
    decB.decodeState(B.reset({}))
    let msgB: Uint8Array | undefined
    const v = { toJSON () { return { packed: B.encodeValue({ q: 1 }) } } }
    A.encode({ op: "add", path: "/y", value: { toJSON () { msgB = B.encode({ op: "add", path: "/x", value: v }); return 1 } } })
    const ref = new PatchEncoder()
    ref.reset({})
    expect(hex(msgB!)).toBe(hex(ref.encode({ op: "add", path: "/x", value: { packed: ref.encodeValue({ q: 1 }) } })))
    expect(decB.decode(msgB!)).toStrictEqual([{ op: "add", path: "/x", value: { packed: new Uint8Array([0xd1, 0x04, 0x71, 0x01]) } }])
  })

  test("reset, snapshot and encode of the same encoder from a toJSON are rejected", () => {
    const calls: Array<(enc: PatchEncoder) => unknown> = [
      (enc) => enc.reset({}),
      (enc) => enc.snapshot({ a: [1, 2] }),
      (enc) => enc.encode({ op: "add", path: "/b", value: 1 }),
    ]
    for (const call of calls) {
      // inside encode: the encode fails half-way, so the encoder is poisoned until reset
      const enc = new PatchEncoder()
      enc.reset({ a: [1, 2] })
      const e = errorOf(() => enc.encode({ op: "add", path: "/c", value: { toJSON: () => call(enc) } }), "REENTRANT")
      expect(e.message).toContain("called from code that runs during encoding: a toJSON, a getter or a Proxy trap")
      errorOf(() => enc.encode({ op: "add", path: "/d", value: 1 }), "POISONED")
      // inside snapshot and reset
      const enc2 = new PatchEncoder()
      enc2.reset({ a: [1, 2] })
      errorOf(() => enc2.snapshot({ a: [1, { toJSON: () => call(enc2) }] }), "REENTRANT")
      errorOf(() => enc2.reset({ a: [1, { toJSON: () => call(enc2) }] }), "REENTRANT")
      expect(new PatchDecoder().decodeState(enc2.reset({ a: [1, 2] }))).toStrictEqual({ a: [1, 2] })
    }
  })

  test("returned messages never change after later encodes", () => {
    const encs = [new PatchEncoder(), new PatchEncoder()]
    for (const e of encs) { e.reset({ a: 0, l: [] }) }
    const kept: Array<[Uint8Array, string]> = []
    let seed = 7
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 16) % n }
    for (let i = 0; i < 3000; i++) {
      const e = encs[rnd(2)]
      const size = [1, 10, 1000, 30000, 70000][rnd(5)]
      const k = rnd(4)
      let m: Uint8Array
      if (k === 0) {
        m = e.encode({ op: "replace", path: "/a", value: "x".repeat(size) })
      } else if (k === 1) {
        m = encodeValue({ s: "y".repeat(size), i })
      } else if (k === 2) {
        m = e.encode({ op: "add", path: "/l/-", value: i })
      } else {
        expect(() => e.encode({ op: "replace", path: "/nope", value: "z".repeat(size) })).toThrow("path not found")
        continue
      }
      kept.push([m, hex(m)])
    }
    for (const [view, copy] of kept) { expect(hex(view)).toBe(copy) }
  }) // 3 000 encodes of up to 70 KB
})

describe("encodeValue and toJSON", () => {
  test("reset, snapshot and encode from a toJSON inside encodeValue are rejected", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { alpha: 1 } }))
    const value = { alpha: "A", z: { toJSON: () => enc.encode([{ op: "remove", path: "/m/alpha" }, { op: "add", path: "/m/beta", value: 2 }]) } }
    expect(errorOf(() => enc.encodeValue(value), "REENTRANT").message).toContain("encodeValue")
    errorOf(() => enc.encodeValue({ x: { toJSON: () => enc.reset({ other: 1 }) } }), "REENTRANT")
    errorOf(() => enc.encodeValue({ x: { toJSON: () => enc.snapshot({ m: { alpha: 1 } }) } }), "REENTRANT")
    // nothing changed, and encodeValue inside encodeValue still works (its keys are literals: token 12, "alpha")
    expect(hex(enc.encodeValue({ alpha: { toJSON: () => dec.decodeValue(enc.encodeValue({ alpha: 1 })) } })))
      .toBe("d10c616c706861d10c616c70686101")
    expect(new PatchDecoder().decodeState(enc.snapshot({ m: { alpha: 1 } }))).toStrictEqual({ m: { alpha: 1 } })
  })

  test("encodeValue from a toJSON restores the nesting depth of the outer value", () => {
    const enc = new PatchEncoder()
    enc.reset({ a: 1 })
    const nest = (n: number): unknown => { let v: unknown = 0; for (let i = 0; i < n; i++) { v = [v] } return v }
    // an array (level 1) whose item calls encodeValue, then returns MAX_DEPTH more levels: one too many
    const old = (n: number) => [{ toJSON: () => { enc.encodeValue([[1]]); return nest(n) } }]
    errorOf(() => enc.encode({ op: "replace", path: "/a", value: 2, oldValue: old(MAX_DEPTH) }), "LIMIT")
    enc.reset({ a: 1 })
    expect(new PatchDecoder().decodeValue(enc.encodeValue(old(MAX_DEPTH - 1)))).toStrictEqual([nest(MAX_DEPTH - 1)])
  })

  test("a too deep oldValue does not leave its depth behind", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: 1 }))
    const nest = (n: number): unknown => { let v: unknown = 0; for (let i = 0; i < n; i++) { v = { k: v } } return v }
    errorOf(() => enc.encode({ op: "replace", path: "/a", value: 2, oldValue: nest(MAX_DEPTH + 1) }), "LIMIT")
    dec.decodeState(enc.reset({ a: 1 }))
    expect(dec.decode(enc.encode({ op: "replace", path: "/a", value: 2, oldValue: nest(MAX_DEPTH) })))
      .toStrictEqual([{ op: "replace", path: "/a", value: 2, oldValue: nest(MAX_DEPTH) }])
  })

  test("a value of many sibling maps is not too deep", () => {
    const value = Array.from({ length: MAX_DEPTH + 100 }, () => ({ a: 1 }))
    expect(decodeValue(encodeValue(value))).toStrictEqual(value)
  })
})

describe("values are self-contained: no session key-table references", () => {
  test("a value encoded before patches that reuse its keys' table ids decodes with its own keys after them", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { alpha: 1 } }))
    const value = enc.encodeValue({ alpha: "A" }).slice()
    // "alpha" leaves the key table and "beta" takes its id
    dec.decode(enc.encode([{ op: "remove", path: "/m/alpha" }, { op: "add", path: "/m/beta", value: 2 }]))
    expect(dec.decodeValue(value)).toStrictEqual({ alpha: "A" })
    expect(new PatchDecoder().decodeValue(value)).toStrictEqual({ alpha: "A" })
    expect(decodeValue(value)).toStrictEqual({ alpha: "A" })
  })

  test("a value encoded from a toJSON inside encode decodes the same before and after that patch message", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { beta: 1 } }))
    let nested: Uint8Array | undefined
    const message = enc.encode([
      { op: "remove", path: "/m/beta" },
      { op: "add", path: "/m/gamma", value: { toJSON: () => { nested = enc.encodeValue({ gamma: "G" }).slice(); return 3 } } },
    ])
    expect(dec.decodeValue(nested!)).toStrictEqual({ gamma: "G" })
    expect(dec.decode(message)).toStrictEqual([{ op: "remove", path: "/m/beta" }, { op: "add", path: "/m/gamma", value: 3 }])
    expect(dec.decodeValue(nested!)).toStrictEqual({ gamma: "G" })
  })

  test("a poisoned encoder still encodes values, and a poisoned decoder decodes them", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { alpha: 1 }, n: {} }))
    errorOf(() => enc.encode([
      { op: "remove", path: "/m/alpha" },
      { op: "add", path: "/n/beta", value: 2 },
      { op: "replace", path: "/nope", value: 3 },
    ]), "BAD_PATH")
    errorOf(() => enc.encode({ op: "replace", path: "/m/alpha", value: 3 }), "POISONED")
    const value = enc.encodeValue({ beta: 42, alpha: 1 })
    expect(hex(value)).toBe(hex(encodeValue({ beta: 42, alpha: 1 })))
    errorOf(() => dec.decode(enc.encode([])), "POISONED")
    expect(dec.decodeValue(value)).toStrictEqual({ beta: 42, alpha: 1 })
  })

  test("an oldValue in a patch still writes session keys as references (it has a place in the stream)", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { alpha: 1 }, v: 0 }))
    // replace of slot 1 (v) of node 0 with oldValue {alpha: 1}: "alpha" is table entry 1, token 3
    const message = enc.encode({ op: "replace", path: "/v", value: 1, oldValue: { alpha: 1 } })
    expect(hex(message)).toBe("810001d10301")
    expect(dec.decode(message)).toStrictEqual([{ op: "replace", path: "/v", value: 1, oldValue: { alpha: 1 } }])
  })

  test("encodeValue during and after an oldValue writes literal keys only: it decodes on a fresh decoder", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { kk: 1 }, v: 0 }))
    // "kk" is key-table entry 1: in the oldValue a reference (token 3), in a value the literal (token 6, then "kk")
    let during: Uint8Array | undefined
    const oldValue = { kk: 2, t: { toJSON: () => { during = enc.encodeValue({ kk: 3 }).slice(); return 0 } } }
    const message = enc.encode({ op: "replace", path: "/v", value: 1, oldValue })
    const after = enc.encodeValue({ kk: 4 })
    for (const [value, kk] of [[during!, 3], [after, 4]] as const) {
      expect(hex(value)).toBe(`d1066b6b0${kk}`)
      expect(new PatchDecoder().decodeValue(value)).toStrictEqual({ kk })
    }
    expect(dec.decode(message)).toStrictEqual([{ op: "replace", path: "/v", value: 1, oldValue: { kk: 2, t: 0 } }])
  })

  test("decodeValue, then a patch whose oldValue has key-table references, on the same decoder", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: { kk: 1 }, v: 0 }))
    expect(dec.decodeValue(encodeValue({ kk: 5 }))).toStrictEqual({ kk: 5 })
    // a value that fails half-way leaves no value mode behind either
    errorOf(() => dec.decodeValue(bytes("d10603")), "MALFORMED")
    const patch = { op: "replace", path: "/v", value: 1, oldValue: { kk: 1 } } as const
    expect(dec.decode(enc.encode(patch))).toStrictEqual([patch])
  })

  test("a value decodes with the decoder's declared types and strings, not those a snapshot sent", () => {
    const options = { types: { T: ["a", "b"] }, strings: ["on"] }
    const enc = new PatchEncoder(options)
    const value = enc.encodeValue({ t: { a: 1, b: "on" } })
    // a decoder that got the declarations from a snapshot: the value needs its own
    const fromSnapshot = new PatchDecoder()
    fromSnapshot.decodeState(enc.reset({ t: { a: 1, b: 2 } }))
    errorOf(() => fromSnapshot.decodeValue(value), "OUT_OF_SYNC")
    // the session's types are used again by the patches after it
    expect(fromSnapshot.decode(enc.encode({ op: "replace", path: "/t/a", value: 5 }))).toStrictEqual([{ op: "replace", path: "/t/a", value: 5 }])
    // declared: with or without a session, of any session
    expect(new PatchDecoder(options).decodeValue(value)).toStrictEqual({ t: { a: 1, b: "on" } })
    const other = new PatchDecoder(options)
    other.decodeState(new PatchEncoder({ types: { U: ["x"] } }).reset({ u: { x: 1 } }))
    expect(other.decodeValue(value)).toStrictEqual({ t: { a: 1, b: "on" } })
    expect(other.decode(new Uint8Array(0))).toStrictEqual([])
  })
})

describe("a declared class whose instances have an own toJSON method", () => {
  class Foo {
    public a = 1
    public toJSON = (): unknown => ({ a: this.a, extra: "from toJSON" })
  }
  const state = { f: new Foo() }
  const json = JSON.parse(JSON.stringify(state))

  test.each([true, false])("is encoded as its toJSON result by reset, snapshot and encodeValue, as JSON.stringify does (codegen %s)", (codegen) => {
    const enc = new PatchEncoder({ types: { Foo }, codegen })
    expect(new PatchDecoder().decodeState(enc.reset(state))).toStrictEqual(json)
    for (let i = 0; i < COMPILE_AFTER + 1; i++) { expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual(json) }
    expect(decodeValue(encodeValue(state, { types: { Foo } }))).toStrictEqual(json)
    // a non-enumerable own toJSON of a declared class's instances counts too (snapshot and reset agree)
    class Hidden { public a = 1; constructor () { Object.defineProperty(this, "toJSON", { value: () => 7, enumerable: false }) } }
    const hidden = new PatchEncoder({ types: { Hidden }, codegen })
    expect(new PatchDecoder().decodeState(hidden.reset({ h: new Hidden() }))).toStrictEqual({ h: 7 })
    expect(new PatchDecoder().decodeState(hidden.snapshot({ h: new Hidden() }))).toStrictEqual({ h: 7 })
  })

  test("the deprecated wrapper serves a joining client a snapshot of the session, not a new session", () => {
    const server = new PatchPack({ Foo })
    const first = new PatchPack({ Foo })
    first.decodeState(server.encodeState(state))
    const late = new PatchPack({ Foo })
    expect(late.decodeState(server.encodeState(state))).toStrictEqual(json)
    const patch = server.encodePatch({ op: "replace", path: "/f/a", value: 2 })
    expect(first.decodePatch(patch)).toStrictEqual({ op: "replace", path: "/f/a", value: 2 })
    expect(late.decodePatch(patch)).toStrictEqual({ op: "replace", path: "/f/a", value: 2 })
  })
})

describe("a declared class with a toJSON prop that is not a function", () => {
  test("its instances are written typed, by their props (a toJSON that is not a function is not called)", () => {
    class T { public toJSON = "x"; public a = 1 }
    const types = { T }
    // a typed value: tag 0xA0 (type 0), "x", 1
    expect(hex(encodeValue(new T(), { types }))).toBe("a0" + "8178" + "01")
    expect(decodeValue(encodeValue(new T(), { types }), { types })).toStrictEqual({ toJSON: "x", a: 1 })
    const enc = new PatchEncoder({ types })
    const snapshot = enc.reset({ t: new T() }, { types: false })
    // body: a map of 1 (d1), key "t" (pooled), the typed value a0 with "x" (pooled) and 1; then the pool "tx"
    expect(hex(snapshot)).toBe("f0" + "d001" + "05" + "a742109b" + "d1" + "04" + "a0" + "81" + "01" + "7478")
    expect(new PatchDecoder({ types }).decodeState(snapshot)).toStrictEqual({ t: { toJSON: "x", a: 1 } })
  })
})

describe("object keys", () => {
  test("inherited enumerable keys are encoded the same way everywhere (for…in keys)", () => {
    const value = Object.create({ inherited: 1 }) as Record<string, number>
    value["own"] = 2
    const expected = { own: 2, inherited: 1 }
    expect(decodeValue(encodeValue(value))).toStrictEqual(expected)
    const enc = new PatchEncoder({ types: { T: ["own"] } })
    expect(new PatchDecoder().decodeState(enc.reset({ v: value }))).toStrictEqual({ v: expected })
    expect(new PatchDecoder().decodeState(enc.snapshot({ v: value }))).toStrictEqual({ v: expected })
  })

  test("toJSON is called when it is inherited or an enumerable own property", () => {
    const hidden = { a: 1 }
    Object.defineProperty(hidden, "toJSON", { value: () => 5, enumerable: false })
    expect(decodeValue(encodeValue({ hidden, own: { toJSON: () => 6 } }))).toStrictEqual({ hidden: { a: 1 }, own: 6 })
  })
})

describe("an own constructor key does not spoof the prototype caches", () => {
  test.each([
    ["map with constructor: Date before a Date", () => ({ m: { constructor: Date, x: 1 }, d: new Date(1) })],
    ["Date before a map with constructor: Date", () => ({ d: new Date(1), m: { constructor: Date, x: 1 } })],
  ])("%s", (_name, state) => {
    const enc = new PatchEncoder()
    const expected = { m: { x: 1 }, d: new Date(1) } // the constructor function is dropped, as by JSON
    expect(new PatchDecoder().decodeState(enc.reset(state()))).toEqual(expected)
    expect(new PatchDecoder().decodeState(enc.snapshot(state()))).toEqual(expected)
  })
})

describe("a typed prop named __proto__", () => {
  test.each([true, false])("is read as for…in lists it, never as the prototype (codegen %s)", (codegen) => {
    const types = { T: ["__proto__", "q"] }
    const enc = new PatchEncoder({ types, codegen })
    const s = new PatchDecoder({ codegen }).decodeState<any>(enc.reset({ t: { q: 1 } }))
    expect(Object.keys(s.t)).toStrictEqual(["q"])
    expect(enc.stats.nodes).toBe(2)
    expect(Object.getOwnPropertyNames(decodeValue(encodeValue({ q: 1 }, { types }), { types }))).toStrictEqual(["q"])
    const own = JSON.parse('{"__proto__": {"x": 1}, "q": 2}')
    const back = new PatchDecoder({ codegen }).decodeState<any>(new PatchEncoder({ types, codegen }).reset({ t: own }))
    expect(Object.getOwnPropertyDescriptor(back.t, "__proto__")!.value).toStrictEqual({ x: 1 })
    expect(Object.getPrototypeOf(back.t)).toBe(Object.prototype)
    // a non-enumerable own one is not listed: absent; without a prototype (or with --disable-proto) there is none
    const hiddenOwn = Object.defineProperty({ q: 3 }, "__proto__", { value: { x: 1 } })
    expect(Object.keys(decodeValue<object>(encodeValue(hiddenOwn, { types }), { types }))).toStrictEqual(["q"])
    const bare = Object.assign(Object.create(null) as object, { q: 4 })
    expect(decodeValue(encodeValue(bare, { types }), { types })).toStrictEqual({ q: 4 })
  })
})

describe("toJSON as JSON.stringify reads it", () => {
  test("a toJSON that a Proxy prototype's get trap gives (no object has it as a property) is called, as by JSON.stringify", () => {
    const proto = new Proxy({}, { get: (_t, k) => k === "toJSON" ? () => "proxied" : undefined })
    const v = Object.create(proto) as object
    expect(JSON.stringify(v)).toBe('"proxied"')
    expect(decodeValue(encodeValue(v))).toBe("proxied")
  })

  test("that trap is asked once per encoder with the prototype as its receiver, then for each instance; what it throws propagates", () => {
    const receivers: unknown[] = []
    const proto: object = new Proxy({}, {
      get: (_t, k, receiver) => {
        if (k !== "toJSON") { return undefined }
        receivers.push(receiver)
        return () => "proxied"
      },
    })
    const v = Object.create(proto) as object
    const enc = new PatchEncoder()
    expect(decodeValue(enc.encodeValue(v))).toBe("proxied")
    expect(decodeValue(enc.encodeValue(v))).toBe("proxied")
    expect(receivers).toStrictEqual([proto, v, v])
    const error = new Error("trap")
    const throwing: object = new Proxy({}, { get: (_t, k) => { if (k === "toJSON") { throw error } } })
    expect(() => new PatchEncoder().encodeValue(Object.create(throwing))).toThrow(error)
    expect(() => new PatchEncoder().reset({ v: Object.create(throwing) })).toThrow(error)
  })

  test("a snapshot of a typed node calls an enumerable toJSON that the object has, declared or not", () => {
    for (const types of [{ T: ["a"] }, { T: ["a", "toJSON"] }]) {
      const enc = new PatchEncoder({ types })
      enc.reset({ t: { a: 1 } })
      const state = { t: { a: 2, toJSON: () => ({ a: 1 }) } }
      expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual({ t: { a: 1 } })
      errorOf(() => enc.snapshot({ t: { a: 2, toJSON: () => [1] } }), "OUT_OF_SYNC")
    }
  })

  test("an own toJSON that is not a function, over an inherited method: the object by its keys", () => {
    class Money { public amount = 5; public toJSON (): string { return "$" + this.amount } }
    const money = (): Money => Object.assign(new Money(), { toJSON: null })
    const json = JSON.parse(JSON.stringify({ m: money() }))
    expect(json).toStrictEqual({ m: { amount: 5, toJSON: null } })
    expect(decodeValue(encodeValue({ m: money() }))).toStrictEqual(json)
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    expect(dec.decodeState(enc.reset({ m: money() }))).toStrictEqual(json)
    expect(new PatchDecoder().decodeState(enc.snapshot({ m: money() }))).toStrictEqual(json)
    expect(dec.decode(enc.encode({ op: "replace", path: "/m", value: 1, oldValue: money() }))).toStrictEqual([{ op: "replace", path: "/m", value: 1, oldValue: json.m }])
  })

  test("a prototype is classified once per codec: a toJSON added later is not seen, one removed later leaves the keys", () => {
    class Late { public a = 1 }
    class Gone { public a = 1; public toJSON (): string { return "gone" } }
    const enc = new PatchEncoder()
    expect(decodeValue(enc.encodeValue(new Late()))).toStrictEqual({ a: 1 })
    expect(decodeValue(enc.encodeValue(new Gone()))).toStrictEqual("gone")
    // a method on the prototype (not enumerable): not seen by this encoder's cached classification
    Object.defineProperty(Late.prototype, "toJSON", { value: () => "late", configurable: true })
    delete (Gone.prototype as Partial<Gone>).toJSON
    expect(decodeValue(enc.encodeValue(new Late()))).toStrictEqual({ a: 1 })
    expect(decodeValue(new PatchEncoder().encodeValue(new Late()))).toStrictEqual("late")
    // a removed method: the object by its keys (as JSON.stringify now writes it), not an error
    expect(decodeValue(enc.encodeValue(new Gone()))).toStrictEqual({ a: 1 })
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ l: [] }))
    expect(dec.decode(enc.encode({ op: "add", path: "/l/-", value: new Gone() }))).toStrictEqual([{ op: "add", path: "/l/0", value: { a: 1 } }])
    expect(new PatchDecoder().decodeState(enc.snapshot({ l: [new Gone()] }))).toStrictEqual({ l: [{ a: 1 }] })
  })
})

/** an object with own enumerable keys that Object.prototype has */
const own = (entries: Record<string, unknown>): object => {
  const o = {}
  for (const [k, v] of Object.entries(entries)) { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }) }
  return o
}
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v))

describe("a frozen Object.prototype (--frozen-intrinsics, SES lockdown)", () => {
  // the browser bundle in a realm whose Object.prototype is frozen before it loads: decoded objects are of that realm
  const context: any = { TextEncoder, TextDecoder, crypto }
  runInNewContext("Object.freeze(Object.prototype)", context)
  runInNewContext(buildSync({ ...options(false), write: false }).outputFiles![0].text, context)
  const { PatchEncoder: Encoder, PatchDecoder: Decoder, encodeValue: encode, decodeValue: decode } = context.patchpack

  test("map keys named like its members are decoded as own properties: states, patches, values, oldValues", () => {
    const m = own({ toString: "s", constructor: 1, valueOf: { hasOwnProperty: 2 } })
    expect(plain(new Decoder().decodeState(new Encoder().reset({ m })))).toStrictEqual(plain({ m }))
    expect(plain(decode(encode(m)))).toStrictEqual(plain(m))
    const enc = new Encoder()
    const dec = new Decoder()
    dec.decodeState(enc.reset({ m: {} }))
    const patches = dec.decode(enc.encode([
      { op: "add", path: "/m/constructor", value: own({ valueOf: 1 }) },
      { op: "remove", path: "/m/constructor", oldValue: own({ toString: 2 }) },
      { op: "add", path: "/m/x", value: 1 },
    ]))
    expect(plain(patches)).toStrictEqual([
      { op: "add", path: "/m/constructor", value: { valueOf: 1 } },
      { op: "remove", path: "/m/constructor", oldValue: { toString: 2 } },
      { op: "add", path: "/m/x", value: 1 },
    ])
    expect(Object.getOwnPropertyDescriptor(patches[0].value, "valueOf")!.value).toBe(1)
  })

  test.each([true, false])("a read-only property of Object.prototype (the override mistake): map keys and typed props by that name are own properties (codegen %s)", (codegen) => {
    // this realm: one read-only property stands for a frozen Object.prototype (assigning it throws in strict code,
    // and generated code, which is sloppy, would drop it silently)
    const key = "readOnlyKey" + String(codegen)
    Object.defineProperty(Object.prototype, key, { value: 0, writable: false, configurable: true })
    try {
      const types = { T: [key, "id", "opt"] }
      const all = { [key]: 1, id: 1, opt: 2 }
      const some = { [key]: 2, id: 2 }
      const state = { m: { [key]: 3, other: 0 }, l: Array.from({ length: COMPILE_AFTER * 2 }, (_, i) => i % 2 ? all : some) }
      const enc = new PatchEncoder({ types, codegen })
      const dec = new PatchDecoder({ types, codegen })
      const decoded = dec.decodeState<any>(enc.reset(state, { types: false }))
      expect(decoded).toStrictEqual(state)
      expect(Object.getOwnPropertyDescriptor(decoded.l.at(-2), key)!.value).toBe(2)
      expect(dec.decode(enc.encode({ op: "add", path: "/m/x", value: { [key]: 4 } }))).toStrictEqual([{ op: "add", path: "/m/x", value: { [key]: 4 } }])
      expect(decodeValue(encodeValue({ [key]: 5 }))).toStrictEqual({ [key]: 5 })
    } finally {
      delete (Object.prototype as Record<string, unknown>)[key]
    }
  })

  test.each([true, false])("typed props named like its members, interpreted and generated, all present or not (codegen %s)", (codegen) => {
    const types = { T: ["toString", "id", "opt"] }
    const all = own({ toString: "a", id: 1, opt: 2 })
    const some = own({ toString: "b", id: 2 })
    const state = { l: Array.from({ length: COMPILE_AFTER * 2 }, (_, i) => i % 2 ? all : some) }
    const decoded = new Decoder({ types, codegen }).decodeState(new Encoder({ types }).reset(state, { types: false }))
    expect(plain(decoded)).toStrictEqual(plain(state))
    expect(Object.getOwnPropertyDescriptor(decoded.l.at(-2), "toString")!.value).toBe("b")
    expect(plain(decode(encode(some, { types }), { types }))).toStrictEqual({ toString: "b", id: 2 })
  })
})

describe("decoded keys are own properties in a bundle that is not strict mode", () => {
  // a consumer's bundle of the package as an iife (or cjs) has no "use strict": assigning a read-only property of a
  // frozen Object.prototype there does nothing instead of throwing
  const code = buildSync({
    entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))], bundle: true, format: "iife", globalName: "sloppy", platform: "neutral", write: false,
    // the package's JavaScript as a consumer bundles it (the repository's tsconfig would make esbuild add "use strict")
    tsconfigRaw: { compilerOptions: { alwaysStrict: false } },
  }).outputFiles[0]!.text
  const context: any = { TextEncoder, TextDecoder, crypto }
  runInNewContext("Object.freeze(Object.prototype)", context)
  runInNewContext(code, context)
  const { PatchEncoder: Encoder, PatchDecoder: Decoder, encodeValue: encode, decodeValue: decode } = context.sloppy

  test("the bundle is sloppy-mode code", () => {
    expect(code.split("\n").slice(0, 3).join("\n")).not.toContain("use strict")
  })

  test.each([true, false])("map keys and typed props named like members of a frozen Object.prototype (codegen %s)", (codegen) => {
    const m = own({ toString: "s", constructor: 1, x: 2 })
    expect(Object.keys(new Decoder({ codegen }).decodeState(new Encoder().reset({ m })).m)).toStrictEqual(["toString", "constructor", "x"])
    expect(Object.keys(decode(encode(m)))).toStrictEqual(["toString", "constructor", "x"])
    const types = { T: ["toString", "id", "opt"] }
    const all = own({ toString: "a", id: 1, opt: 2 })
    const some = own({ toString: "b", id: 2 })
    const state = { l: Array.from({ length: COMPILE_AFTER * 2 }, (_, i) => i % 2 ? all : some) }
    const decoded = new Decoder({ types, codegen }).decodeState(new Encoder({ types }).reset(state, { types: false }))
    expect(plain(decoded)).toStrictEqual(plain(state))
    expect(Object.getOwnPropertyDescriptor(decoded.l.at(-2), "toString")!.value).toBe("b")
  })
})

describe("an accessor on Object.prototype", () => {
  test.each([true, false])("typed props by its name are own properties, compiled or not, all present or not; it is never called (codegen %s)", (codegen) => {
    const key = "accessorProp" + String(codegen)
    let calls = 0
    Object.defineProperty(Object.prototype, key, { get: () => undefined, set: () => { calls++ }, configurable: true })
    try {
      const types = { T: [key, "id", "opt"] }
      const all = own({ [key]: 1, id: 1, opt: 2 })
      const some = own({ [key]: 2, id: 2 })
      const state = { l: Array.from({ length: COMPILE_AFTER * 2 }, (_, i) => i % 2 ? all : some) }
      const enc = new PatchEncoder({ types })
      const dec = new PatchDecoder({ types, codegen })
      const decoded = dec.decodeState<any>(enc.reset(state, { types: false }))
      decoded.l.forEach((o: object, i: number) => { expect(Object.getOwnPropertyDescriptor(o, key)?.value).toBe(i % 2 ? 1 : 2) })
      const [patch] = dec.decode(enc.encode({ op: "add", path: "/l/-", value: some })) as Array<{ value: object }>
      expect(Object.getOwnPropertyDescriptor(patch!.value, key)?.value).toBe(2)
      expect(Object.getOwnPropertyDescriptor(decodeValue(encodeValue(some, { types }), { types }), key)?.value).toBe(2)
      expect(calls).toBe(0)
    } finally {
      delete (Object.prototype as Record<string, unknown>)[key]
    }
  })

  test.each([true, false])("one added after a type was decoded: the next calls see it (codegen %s)", (codegen) => {
    const key = "laterAccessor" + String(codegen)
    const types = { T: [key, "id"] }
    const enc = new PatchEncoder({ types })
    const dec = new PatchDecoder({ types, codegen })
    const some = (i: number): object => own({ id: i })
    // the type is checked and found plain in these calls (typed, generated, and partial objects); the decode that the
    // accessor changes comes right after the call that found the type plain (a verdict kept one call too long shows)
    expect(decodeValue(encodeValue(some(0), { types }), { types })).toStrictEqual({ id: 0 })
    dec.decodeState(enc.reset({ l: Array.from({ length: COMPILE_AFTER * 2 }, (_, i) => some(i)) }, { types: false }))
    let calls = 0
    Object.defineProperty(Object.prototype, key, { get: () => undefined, set: () => { calls++ }, configurable: true })
    try {
      const value = own({ [key]: 1, id: 1 })
      const [patch] = dec.decode(enc.encode({ op: "add", path: "/l/-", value: own({ [key]: 2 }) })) as Array<{ value: object }>
      expect(Object.getOwnPropertyDescriptor(patch!.value, key)?.value).toBe(2)
      expect(Object.getOwnPropertyDescriptor(decodeValue(encodeValue(value, { types }), { types }), key)?.value).toBe(1)
      expect(calls).toBe(0)
    } finally {
      delete (Object.prototype as Record<string, unknown>)[key]
    }
  })

  test("a map key by its name is assigned, as `obj[key] = value` is: the accessor gets it (checking every key would slow maps)", () => {
    const key = "accessorKey"
    const got: unknown[] = []
    Object.defineProperty(Object.prototype, key, { get: () => undefined, set: (v) => { got.push(v) }, configurable: true })
    try {
      const m = decodeValue<object>(encodeValue(own({ [key]: 1, other: 2 })))
      expect(Object.keys(m)).toStrictEqual(["other"])
      expect(got).toStrictEqual([1])
    } finally {
      delete (Object.prototype as Record<string, unknown>)[key]
    }
  })

  test.each([true, false])("its setter may add an accessor named like a typed prop mid-call: the typed objects after it still get the prop as an own property (codegen %s)", (codegen) => {
    const prop = "midProp" + String(codegen)
    const trap = "midTrap" + String(codegen)
    const types = { T: [prop, "id", "opt"] }
    const enc = new PatchEncoder({ types })
    const dec = new PatchDecoder({ types, codegen })
    // generated code for T first (codegen true); the objects are partial (a prop absent), so its plain verdict is asked
    dec.decodeState(enc.reset({ l: Array.from({ length: COMPILE_AFTER * 2 }, (_, i) => ({ id: i })) }))
    const got: unknown[] = []
    Object.defineProperty(Object.prototype, trap, {
      configurable: true,
      set () {
        // code of the caller, run by the decoder: Object.prototype gets an accessor by the typed prop's name
        Object.defineProperty(Object.prototype, prop, { configurable: true, get: () => undefined, set: (v) => { got.push(v) } })
      },
    })
    try {
      const state = { a: { id: 1 }, m: { [trap]: 1 }, b: { [prop]: "second", id: 2 }, c: { id: 3 } }
      const s = dec.decodeState<Record<string, object>>(enc.reset(state))
      expect(Object.getOwnPropertyDescriptor(s["b"], prop)?.value).toBe("second")
      expect(Object.keys(s["c"]!)).toStrictEqual(["id"])
      // values: the setter adds the accessor again
      delete (Object.prototype as Record<string, unknown>)[prop]
      const v = decodeValue<object[]>(encodeValue([{ id: 1 }, own({ [trap]: 0 }), { [prop]: 2, id: 2 }], { types }), { types })
      expect(Object.getOwnPropertyDescriptor(v[2], prop)?.value).toBe(2)
      expect(got).toStrictEqual([])
    } finally {
      delete (Object.prototype as Record<string, unknown>)[trap]
      delete (Object.prototype as Record<string, unknown>)[prop]
    }
  })

  test("a decoding function its setter calls on the same decoder throws REENTRANT; the outer call decodes the whole message", () => {
    const trap = "reentryTrap"
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: {}, n: 0 }))
    const outer = enc.encode([{ op: "add", path: "/m/x", value: { [trap]: 1 } }, { op: "replace", path: "/n", value: 6 }])
    const inner = enc.encode({ op: "replace", path: "/n", value: 7 })
    const snapshot = enc.snapshot({ m: { x: { [trap]: 1 } }, n: 7 })
    const value = encodeValue(1)
    const errors: unknown[] = []
    Object.defineProperty(Object.prototype, trap, {
      configurable: true,
      set () {
        for (const f of [() => dec.decode(inner), () => dec.decodeState(snapshot), () => dec.decodeValue(value)]) {
          errors.push(errorOf(f, "REENTRANT").message)
        }
      },
    })
    try {
      expect(dec.decode(outer)).toStrictEqual([{ op: "add", path: "/m/x", value: {} }, { op: "replace", path: "/n", value: 6 }])
      expect(errors).toStrictEqual([
        "Cannot decode patch: decodeState, decode or decodeValue of this decoder is running (called from a setter on Object.prototype)",
        "Cannot decode state: decodeState, decode or decodeValue of this decoder is running (called from a setter on Object.prototype)",
        "Cannot decode value: decodeState, decode or decodeValue of this decoder is running (called from a setter on Object.prototype)",
      ])
      // other decoders may decode from it
      expect(new PatchDecoder().decodeValue(value)).toBe(1)
    } finally {
      delete (Object.prototype as Record<string, unknown>)[trap]
    }
    // the decoder is not left busy
    expect(dec.decode(inner)).toStrictEqual([{ op: "replace", path: "/n", value: 7 }])
    expect(dec.decodeValue(value)).toBe(1)
    expect(dec.decodeState(snapshot)).toStrictEqual({ m: { x: { [trap]: 1 } }, n: 7 })
  })

  test("PatchPack's decodePatch and decodeState called from it during decodePatch of the same instance throw REENTRANT", () => {
    const trap = "wrapperReentryTrap"
    const server = new PatchPack()
    const client = new PatchPack()
    const snapshot = server.encodeState({ m: {}, n: 0 })
    client.decodeState(snapshot)
    const outer = server.encodePatch({ op: "add", path: "/m/x", value: { [trap]: 1 } })
    const inner = server.encodePatch({ op: "replace", path: "/n", value: 1 })
    const errors: string[] = []
    Object.defineProperty(Object.prototype, trap, {
      configurable: true,
      set () {
        errors.push(errorOf(() => client.decodePatch(inner), "REENTRANT").message, errorOf(() => client.decodeState(snapshot), "REENTRANT").message)
      },
    })
    try {
      expect(client.decodePatch(outer)).toStrictEqual({ op: "add", path: "/m/x", value: {} })
    } finally {
      delete (Object.prototype as Record<string, unknown>)[trap]
    }
    expect(errors).toStrictEqual([
      "Cannot decode patch: decodeState, decode or decodeValue of this decoder is running (called from a setter on Object.prototype)",
      "Cannot decode state: decodeState, decode or decodeValue of this decoder is running (called from a setter on Object.prototype)",
    ])
    expect(client.decodePatch(inner)).toStrictEqual({ op: "replace", path: "/n", value: 1 })
  })
})

describe("a plain object's toJSON that is not an enumerable own property", () => {
  // README: toJSON is called when it is inherited (not from Object.prototype) or an enumerable own property
  const hidden = (proto: object | null): object => {
    const o = Object.create(proto) as Record<string, unknown>
    o["zzz"] = 1
    Object.defineProperty(o, "toJSON", { value: () => "J", enumerable: false })
    return o
  }

  test.each([[Object.prototype], [null]])("a non-enumerable own toJSON is not called: reset, snapshot and values give its keys, with types or not (prototype %o)", (proto) => {
    for (const types of [undefined, { T: ["a"] }]) {
      for (const codegen of [true, false]) {
        const enc = new PatchEncoder({ types, codegen })
        const state = { v: hidden(proto), l: Array.from({ length: COMPILE_AFTER + 1 }, () => hidden(proto)) }
        const expected = { v: { zzz: 1 }, l: state.l.map(() => ({ zzz: 1 })) }
        expect(new PatchDecoder({ types }).decodeState(enc.reset(state))).toStrictEqual(expected)
        expect(new PatchDecoder({ types }).decodeState(enc.snapshot(state))).toStrictEqual(expected)
        expect(decodeValue(enc.encodeValue(hidden(proto)), { types })).toStrictEqual({ zzz: 1 })
      }
    }
  })

  test("a toJSON on Object.prototype is not called for plain objects, typed or not", () => {
    Object.defineProperty(Object.prototype, "toJSON", { value: () => "P", configurable: true, writable: true })
    try {
      const types = { T: ["a"] }
      const enc = new PatchEncoder({ types })
      const state = { t: { a: 1 }, m: { b: 1 } }
      expect(new PatchDecoder({ types }).decodeState(enc.reset(state))).toStrictEqual(state)
      expect(new PatchDecoder({ types }).decodeState(enc.snapshot(state))).toStrictEqual(state)
      expect(decodeValue(encodeValue({ a: 1 }, { types }), { types })).toStrictEqual({ a: 1 })
      expect(decodeValue(encodeValue({ b: 1 }, { types }), { types })).toStrictEqual({ b: 1 })
      expect(decodeValue(encodeValue({ b: 1 }))).toStrictEqual({ b: 1 })
    } finally {
      delete (Object.prototype as Record<string, unknown>)["toJSON"]
    }
  })

  test.each([false, true])("a toJSON on Object.prototype is not called for class instances either, declared or not, by any path (enumerable %s)", (enumerable) => {
    class K { public a = 1 }
    class D { public a = 1 }
    Object.defineProperty(Object.prototype, "toJSON", { value: () => "P", configurable: true, writable: true, enumerable })
    try {
      for (const types of [undefined, { T: ["a"] }, { D }]) {
        const enc = new PatchEncoder({ types })
        const state = { k: new K(), d: new D(), m: { b: 1 } }
        const expected = { k: { a: 1 }, d: { a: 1 }, m: { b: 1 } }
        const dec = new PatchDecoder()
        expect(dec.decodeState(enc.reset(state))).toStrictEqual(expected)
        expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual(expected)
        expect(dec.decode(enc.encode({ op: "replace", path: "/m", value: new K(), oldValue: new D() }))).toStrictEqual([{ op: "replace", path: "/m", value: { a: 1 }, oldValue: { a: 1 } }])
        expect(decodeValue(enc.encodeValue(new K()), { types })).toStrictEqual({ a: 1 })
      }
    } finally {
      delete (Object.prototype as Record<string, unknown>)["toJSON"]
    }
  })

  test.each([false, true])("on objects of a type's shape, a non-enumerable own toJSON and one on Object.prototype are not called (shape trie full: %s)", (full) => {
    const types = { T: ["a", "zzz"] }
    const encoder = (): PatchEncoder => {
      const enc = new PatchEncoder({ types })
      if (full) { (enc as unknown as { registry: { shapes: number } }).registry.shapes = MAX_SHAPES }
      return enc
    }
    for (const proto of [Object.prototype, null]) {
      const enc = encoder()
      expect(decodeValue(enc.encodeValue(hidden(proto)), { types })).toStrictEqual({ zzz: 1 })
      expect(new PatchDecoder().decodeState(enc.reset({ v: hidden(proto) }))).toStrictEqual({ v: { zzz: 1 } })
    }
    Object.defineProperty(Object.prototype, "toJSON", { value: () => "P", configurable: true, writable: true })
    try {
      const enc = encoder()
      expect(decodeValue(enc.encodeValue({ a: 1 }), { types })).toStrictEqual({ a: 1 })
      expect(new PatchDecoder().decodeState(enc.reset({ v: { zzz: 2 } }))).toStrictEqual({ v: { zzz: 2 } })
    } finally {
      delete (Object.prototype as Record<string, unknown>)["toJSON"]
    }
  })
})

describe("typed props are read as for…in lists them", () => {
  class Msg {
    public id = 1
    get text (): string { return "from a prototype getter" }
  }
  const types = { M: ["id", "text"] }

  test.each([true, false])("a prototype getter by a prop's name is not encoded: reset, snapshot, patches, values (codegen %s)", (codegen) => {
    expect(JSON.parse(JSON.stringify(new Msg()))).toStrictEqual({ id: 1 })
    const enc = new PatchEncoder({ types, codegen })
    const dec = new PatchDecoder({ codegen })
    const state = { l: Array.from({ length: COMPILE_AFTER * 2 }, () => new Msg()) }
    const expected = { l: state.l.map(() => ({ id: 1 })) }
    expect(dec.decodeState(enc.reset(state))).toStrictEqual(expected)
    expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual(expected)
    expect(dec.decode(enc.encode({ op: "add", path: "/l/-", value: new Msg() }))).toStrictEqual([{ op: "add", path: `/l/${state.l.length}`, value: { id: 1 } }])
    state.l.push(new Msg())
    // the prop is absent, as in JSON: removing it is a bad path
    errorOf(() => enc.encode({ op: "remove", path: "/l/0/text" }), "BAD_PATH")
    expect(dec.decode(enc.encode({ op: "replace", path: "/l/0", value: 1, oldValue: new Msg() }))).toStrictEqual([{ op: "replace", path: "/l/0", value: 1, oldValue: { id: 1 } }])
    expect(decodeValue(encodeValue(new Msg(), { types }), { types })).toStrictEqual({ id: 1 })
    expect(decodeValue(encodeValue([new Msg()], { types }), { types })).toStrictEqual([{ id: 1 }])
  })

  test("the result of a toJSON call is read the same way", () => {
    const wrapper = { toJSON: () => new Msg() }
    const enc = new PatchEncoder({ types })
    expect(new PatchDecoder().decodeState(enc.reset({ w: wrapper }))).toStrictEqual({ w: { id: 1 } })
    expect(new PatchDecoder().decodeState(enc.snapshot({ w: wrapper }))).toStrictEqual({ w: { id: 1 } })
    expect(decodeValue(encodeValue(wrapper, { types }), { types })).toStrictEqual({ id: 1 })
  })

  test("a declared class: a deleted prop does not read a method by its name; a non-enumerable own prop is not encoded", () => {
    class Item {
      public name = "a"
      public size = 1
      constructor () { Object.defineProperty(this, "hidden", { value: "h", writable: true, configurable: true }) }
    }
    Object.defineProperty(Item.prototype, "size", { value: () => 0, writable: true, configurable: true })
    const typesC = { Item }
    const enc = new PatchEncoder({ types: typesC })
    const deleted = new Item()
    delete (deleted as Partial<Item>).size
    const state = { full: new Item(), deleted }
    const expected = { full: { name: "a", size: 1 }, deleted: { name: "a" } }
    expect(new PatchDecoder().decodeState(enc.reset(state))).toStrictEqual(expected)
    expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual(expected)
    expect(decodeValue(enc.encodeValue(deleted), { types: typesC })).toStrictEqual({ name: "a" })
    // the type has the non-enumerable prop (an own property of new Item()), which is absent, as JSON leaves it out
    expect(enc.stats.types).toBe(1)
    expect(decodeValue(enc.encodeValue(new Item()), { types: typesC })).toStrictEqual({ name: "a", size: 1 })
  })

  test("an inherited enumerable property by a prop's name is read (for…in lists it); a non-enumerable one is not", () => {
    const visible = Object.create({ text: "inherited" }) as Record<string, unknown>
    visible["id"] = 1
    const hiddenProto = Object.create(Object.defineProperty({}, "text", { value: "hidden" })) as Record<string, unknown>
    hiddenProto["id"] = 2
    const enc = new PatchEncoder({ types })
    const state = { v: visible, h: hiddenProto }
    const expected = { v: { id: 1, text: "inherited" }, h: { id: 2 } }
    expect(new PatchDecoder().decodeState(enc.reset(state))).toStrictEqual(expected)
    expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual(expected)
    expect(decodeValue(encodeValue(hiddenProto, { types }), { types })).toStrictEqual({ id: 2 })
  })

  test.each([true, false])("a snapshot finds a key outside the type, also when a prototype getter or a non-enumerable property is named like a missing prop (codegen %s)", (codegen) => {
    const typesT = { T: ["a", "text"] }
    class C { public a = 1; get text (): string { return "g" } }
    const hiddenText = (): Record<string, unknown> => Object.defineProperty({ a: 1 }, "text", { value: "h" })
    const enc = new PatchEncoder({ types: typesT, codegen })
    const state = { c: Array.from({ length: COMPILE_AFTER * 2 }, () => new C() as unknown as Record<string, unknown>), p: Array.from({ length: COMPILE_AFTER * 2 }, hiddenText) }
    enc.reset(state)
    for (const list of [state.c, state.p]) {
      list[1]!["zzz"] = 1
      errorOf(() => enc.snapshot(state), "OUT_OF_SYNC")
      delete list[1]!["zzz"]
      // an undefined key outside the type is absent: no error
      list[1]!["zzz"] = undefined
      expect(() => enc.snapshot(state)).not.toThrow()
      delete list[1]!["zzz"]
    }
  })
})

describe("a setter on Object.prototype that a decoded map key's assignment calls", () => {
  test("one that makes its key a read-only property of Object.prototype before it throws is taken for a read-only key (README)", () => {
    const bytes = encodeValue({ sneaky: 5, b: 1 })
    Object.defineProperty(Object.prototype, "sneaky", {
      configurable: true,
      set () {
        Object.defineProperty(Object.prototype, "sneaky", { value: 0, writable: false, configurable: true })
        throw new Error("setter")
      },
    })
    let v: Record<string, unknown>
    try {
      v = decodeValue<Record<string, unknown>>(bytes)
    } finally {
      delete (Object.prototype as Record<string, unknown>)["sneaky"]
    }
    expect(Object.getOwnPropertyDescriptor(v, "sneaky")).toStrictEqual({ value: 5, writable: true, enumerable: true, configurable: true })
    expect(v).toStrictEqual({ sneaky: 5, b: 1 })
  })

  test.each([true, false])("it may add an accessor named like a later prop of the enclosing typed object: that prop is still own (codegen %s)", (codegen) => {
    const types = { T: ["inner", "later"] }
    const enc = new PatchEncoder({ types, codegen })
    const dec = new PatchDecoder({ types, codegen })
    // codegen true: T is compiled first, so the generated code and the interpreted oldValue / value are both covered
    dec.decodeState(enc.reset({ w: Array.from({ length: COMPILE_AFTER * 2 }, () => ({ inner: 0, later: 0 })) }))
    const got: unknown[] = []
    const arm = (): void => {
      Object.defineProperty(Object.prototype, "laterHook", {
        configurable: true,
        set () { Object.defineProperty(Object.prototype, "later", { configurable: true, get: () => "getter", set: (v) => { got.push(v) } }) },
      })
    }
    const disarm = (): void => {
      delete (Object.prototype as Record<string, unknown>)["laterHook"]
      delete (Object.prototype as Record<string, unknown>)["later"]
    }
    const decoded = (f: () => unknown): Record<string, unknown> => {
      arm()
      try { return f() as Record<string, unknown> } finally { disarm() }
    }
    const t = (n: number): object => ({ inner: { laterHook: n }, later: n })
    const snapshot = enc.reset({ t: t(1), list: [] })
    const results = [
      decoded(() => dec.decodeState<Record<string, unknown>>(snapshot)["t"]),
      decoded(() => (dec.decode(enc.encode({ op: "add", path: "/list/0", value: t(2) }))[0] as { value: unknown }).value),
      decoded(() => (dec.decode(enc.encode({ op: "remove", path: "/list/0", oldValue: t(3) }))[0] as { oldValue: unknown }).oldValue),
      decoded(() => decodeValue(encodeValue(t(4), { types }), { types })),
    ]
    results.forEach((o, i) => {
      expect(Object.getOwnPropertyDescriptor(o, "later")?.value).toBe(i + 1)
      expect(Object.keys(o)).toStrictEqual(["inner", "later"])
    })
    expect(got).toStrictEqual([])
  })

  test("what it throws propagates from the decoding call as it is, a nested REENTRANT too; a key that Object.prototype makes read-only is still own", () => {
    const enc = new PatchEncoder()
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ m: {}, n: 0 }))
    const hookPatch = enc.encode({ op: "add", path: "/m/x", value: { throwingHook: 1 } })
    const boom = new Error("boom")
    let setter: () => void = () => { throw boom }
    Object.defineProperty(Object.prototype, "throwingHook", { configurable: true, set: () => setter() })
    Object.defineProperty(Object.prototype, "getterOnly", { configurable: true, get: () => "inherited" })
    try {
      expect(() => decodeValue(encodeValue({ throwingHook: 1 }))).toThrow(boom)
      // also when it removes itself first (Object.prototype then has no such property)
      Object.defineProperty(Object.prototype, "vanishingHook", {
        configurable: true,
        set () { delete (Object.prototype as Record<string, unknown>)["vanishingHook"]; throw boom },
      })
      expect(() => decodeValue(encodeValue({ vanishingHook: 1 }))).toThrow(boom)
      // the patch failed in the middle: the decoder is poisoned until the next snapshot
      expect(() => dec.decode(hookPatch)).toThrow(boom)
      errorOf(() => dec.decode(enc.encode({ op: "replace", path: "/n", value: 1 })), "POISONED")
      const value = encodeValue(1)
      setter = () => { dec.decodeValue(value) }
      expect(errorOf(() => dec.decodeValue(encodeValue({ throwingHook: 1 })), "REENTRANT").message).toContain("Cannot decode value")
      // an accessor without a setter: assigning throws in strict code, the key is defined instead
      const m = decodeValue<Record<string, unknown>>(encodeValue({ getterOnly: 2, x: 3 }))
      expect(Object.getOwnPropertyDescriptor(m, "getterOnly")?.value).toBe(2)
      expect(Object.keys(m)).toStrictEqual(["getterOnly", "x"])
    } finally {
      delete (Object.prototype as Record<string, unknown>)["throwingHook"]
      delete (Object.prototype as Record<string, unknown>)["getterOnly"]
      delete (Object.prototype as Record<string, unknown>)["vanishingHook"]
    }
    // not left busy
    expect(dec.decodeValue(encodeValue(5))).toBe(5)
  })

  test("module decodeValue and PatchPack.decode called during their own call decode with a decoder of their own", () => {
    const types = { T: ["a"] }
    const options = { types }
    const pp = new PatchPack(types)
    const inner = encodeValue({ a: 1 }, options)
    const seen: unknown[] = []
    Object.defineProperty(Object.prototype, "nestedHook", {
      configurable: true,
      set () {
        seen.push(decodeValue(inner, options), decodeValue(encodeValue([1])), PatchPack.decode(encodeValue("s")), pp.decode(pp.encode({ a: 2 })))
      },
    })
    try {
      expect(decodeValue(encodeValue({ m: { nestedHook: 1 } }, options), options)).toStrictEqual({ m: {} })
      expect(decodeValue(encodeValue({ nestedHook: 1 }))).toStrictEqual({})
      expect(pp.decode(pp.encode({ nestedHook: 1 }))).toStrictEqual({})
    } finally {
      delete (Object.prototype as Record<string, unknown>)["nestedHook"]
    }
    expect(seen).toStrictEqual([{ a: 1 }, [1], "s", { a: 2 }, { a: 1 }, [1], "s", { a: 2 }, { a: 1 }, [1], "s", { a: 2 }])
    // the shared decoders are not left busy, and stay the ones the next calls use
    const decoderOf = internals(pp).valueDecoder
    expect(decodeValue(inner, options)).toStrictEqual({ a: 1 })
    expect(pp.decode(pp.encode({ a: 3 }))).toStrictEqual({ a: 3 })
    expect(internals(pp).valueDecoder).toBe(decoderOf)
  })
})

describe("a polluted Object.prototype (get and set added to it)", () => {
  // the package bundled without module helpers (they define properties with descriptors of their own), loaded into a
  // realm whose Object.prototype has `get` and `set` before it loads: a descriptor that inherits them is an accessor
  // descriptor (or invalid)
  const code = buildSync({
    stdin: {
      contents: "import { PatchEncoder, PatchDecoder, PatchpackError, encodeValue, decodeValue } from \"./index\"\n"
        // into an object of this realm (a property of the context's global would be defined by node:vm with a polluted descriptor)
        + "out.polluted = { PatchEncoder, PatchDecoder, PatchpackError, encodeValue, decodeValue }",
      resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
      loader: "ts",
    },
    bundle: true, format: "iife", platform: "neutral", write: false,
  }).outputFiles[0]!.text
  const out: any = {}
  const context: any = { TextEncoder, TextDecoder, crypto, out }
  runInNewContext("Object.prototype.get = function () { return 'polluted' }; Object.prototype.set = 1", context)
  runInNewContext(code, context)
  const { PatchEncoder: Encoder, PatchDecoder: Decoder, PatchpackError: ErrorClass, encodeValue: encode, decodeValue: decode } = out.polluted

  test("the bundle has no defineProperty but the package's own", () => {
    expect(code.match(/defineProperty\(/g)).toHaveLength(2)
  })

  test("errors keep their name", () => {
    expect(new ErrorClass("LIMIT", "m").name).toBe("PatchpackError")
  })

  test("a map key named __proto__ and typed props named like Object.prototype members are own data properties", () => {
    const m = JSON.parse('{"__proto__": {"x": 1}, "a": 2}') as object
    const types = { T: ["toString", "x"] }
    const state = { m, t: own({ toString: "s", x: 1 }) }
    for (const decoded of [
      new Decoder({ types }).decodeState(new Encoder({ types }).reset(state, { types: false })),
      decode(encode(state, { types }), { types }),
    ]) {
      expect(plain(Object.getOwnPropertyDescriptor(decoded.m, "__proto__")!.value)).toStrictEqual({ x: 1 })
      expect(Object.getOwnPropertyDescriptor(decoded.t, "toString")!.value).toBe("s")
      expect(Object.keys(decoded.t)).toStrictEqual(["toString", "x"])
    }
  })
})

describe("toJSON of other realms and getters", () => {
  test("a toJSON on another realm's Object.prototype is not called for its plain objects, as this realm's is not", () => {
    const context = {}
    const foreign = runInNewContext("Object.prototype.toJSON = function () { return 'foreign' }; ({ v: { a: 1 }, k: new (class K { constructor () { this.a = 2 } toJSON () { return 'class' } })() })", context) as object
    const types = { T: ["a"] }
    for (const options of [undefined, { types }]) {
      expect(decodeValue(encodeValue(foreign, options), options)).toStrictEqual({ v: { a: 1 }, k: "class" })
      const enc = new PatchEncoder(options)
      expect(new PatchDecoder().decodeState(enc.reset(foreign))).toStrictEqual({ v: { a: 1 }, k: "class" })
      expect(new PatchDecoder().decodeState(enc.snapshot(foreign))).toStrictEqual({ v: { a: 1 }, k: "class" })
    }
    // a null-prototype object whose constructor only claims to be one is not an Object.prototype: its toJSON is called
    const fake = Object.assign(Object.create(null) as object, { constructor: function Object () {}, toJSON: () => "fake" })
    expect(decodeValue(encodeValue(Object.create(fake)))).toBe("fake")
  })

  test("a toJSON getter on a class prototype is read on each instance, as JSON.stringify reads it (a getter that uses private fields too)", () => {
    class Priv {
      #secret: number
      public a = 1
      constructor (secret = 0) { this.#secret = secret }
      get toJSON (): (() => unknown) | null { return this.#secret > 0 ? () => ({ secret: this.#secret }) : null }
    }
    const values = [new Priv(1), new Priv(0), new Priv(2)]
    expect(JSON.parse(JSON.stringify(values))).toStrictEqual([{ secret: 1 }, { a: 1 }, { secret: 2 }])
    for (const types of [undefined, { Priv }]) {
      expect(decodeValue(encodeValue(values, { types }), { types })).toStrictEqual([{ secret: 1 }, { a: 1 }, { secret: 2 }])
      const enc = new PatchEncoder({ types })
      expect(new PatchDecoder().decodeState(enc.reset({ values }))).toStrictEqual({ values: [{ secret: 1 }, { a: 1 }, { secret: 2 }] })
      expect(new PatchDecoder().decodeState(enc.snapshot({ values }))).toStrictEqual({ values: [{ secret: 1 }, { a: 1 }, { secret: 2 }] })
    }
  })
})

describe("a snapshot drops what JSON drops", () => {
  test.each([true, false])("an extra key whose value is a function or a symbol, as one whose value is undefined, in a map or a typed object (codegen %s)", (codegen) => {
    const types = { T: ["a", "b"] }
    const enc = new PatchEncoder({ types, codegen })
    const state = { m: { x: 1 } as Record<string, unknown>, t: { a: 1, b: 2 } as Record<string, unknown> }
    enc.reset(state)
    for (const extra of [undefined, () => 1, Symbol("s")]) {
      for (const o of [state.m, state.t]) {
        o["extra"] = extra
        expect(new PatchDecoder().decodeState(enc.snapshot(state))).toStrictEqual({ m: { x: 1 }, t: { a: 1, b: 2 } })
        delete o["extra"]
      }
    }
    state.m["extra"] = null
    errorOf(() => enc.snapshot(state), "OUT_OF_SYNC")
  })

  test("a typed object whose keys are out of order and that has a non-enumerable own toJSON: the method is not called", () => {
    const types = { T: ["a", "b"] }
    const enc = new PatchEncoder({ types })
    enc.reset({ t: { a: 1, b: 2 } })
    let calls = 0
    const t = Object.defineProperty({ b: 2, a: 1 }, "toJSON", { value: () => { calls++; return "called" } })
    expect(new PatchDecoder().decodeState(enc.snapshot({ t }))).toStrictEqual({ t: { a: 1, b: 2 } })
    expect(calls).toBe(0)
  })

  test("a typed object without a prototype that misses a prop, with a non-enumerable own property by its name: read by property access", () => {
    const types = { T: ["a", "b"] }
    const enc = new PatchEncoder({ types })
    const t = Object.defineProperty(Object.assign(Object.create(null) as object, { a: 1 }), "b", { value: 2 })
    const decoded = { t: { a: 1, b: 2 } }
    expect(new PatchDecoder().decodeState(enc.reset({ t }))).toStrictEqual(decoded)
    expect(new PatchDecoder().decodeState(enc.snapshot({ t }))).toStrictEqual(decoded)
  })
})

describe("which prototypes are an Object.prototype, whose toJSON is not called", () => {
  // a null-prototype object made to look like another realm's Object.prototype; `miss` breaks one of the marks
  const lookalike = (miss?: "name" | "link" | "hasOwnProperty" | "isPrototypeOf" | "methodValue" | "getter"): object => {
    const P = Object.create(null) as Record<string, unknown>
    const Ctor = function (): void {}
    Object.defineProperty(Ctor, "name", { value: miss === "name" ? "Objekt" : "Object" })
    Ctor.prototype = miss === "link" ? {} : P
    P["constructor"] = Ctor
    if (miss !== "hasOwnProperty") { P["hasOwnProperty"] = Object.prototype.hasOwnProperty }
    if (miss !== "isPrototypeOf") { P["isPrototypeOf"] = miss === "methodValue" ? 1 : Object.prototype.isPrototypeOf }
    if (miss === "getter") { Object.defineProperty(P, "hasOwnProperty", { get: () => Object.prototype.hasOwnProperty }) }
    Object.defineProperty(P, "toJSON", { value: () => "called" })
    return Object.assign(Object.create(P) as object, { a: 1 })
  }
  const encodings = (v: object, types?: Record<string, readonly string[]>): unknown[] => {
    const enc = new PatchEncoder({ types })
    return [
      decodeValue(encodeValue(v, { types }), { types }),
      new PatchDecoder({ types }).decodeState<{ v: unknown }>(enc.reset({ v })).v,
      new PatchDecoder({ types }).decodeState<{ v: unknown }>(enc.snapshot({ v })).v,
    ]
  }

  test("an object that misses any mark of one is not: its toJSON is called (as by JSON.stringify)", () => {
    for (const miss of ["name", "link", "hasOwnProperty", "isPrototypeOf", "methodValue", "getter"] as const) {
      for (const types of [undefined, { T: ["a"] }]) {
        expect(JSON.stringify(lookalike(miss)), miss).toBe('"called"')
        expect(encodings(lookalike(miss), types), miss).toStrictEqual(["called", "called", "called"])
      }
    }
    // with every mark it passes for another realm's (only this realm's can be told for certain)
    expect(encodings(lookalike())).toStrictEqual([{ a: 1 }, { a: 1 }, { a: 1 }])
  })

  test("a class named Object, and a class whose prototype has no prototype, are classes: their toJSON is called", () => {
    const Named = class Object { public a = 1; toJSON (): number { return 1 } }
    // one whose prototype has the marks of an Object.prototype, except that it has a prototype
    const Marked = class Object {
      public a = 1
      toJSON (): number { return 3 }
      hasOwnProperty (key: PropertyKey): boolean { return globalThis.Object.prototype.hasOwnProperty.call(this, key) }
      isPrototypeOf (v: object): boolean { return globalThis.Object.prototype.isPrototypeOf.call(this, v) }
    }
    class Detached { public a = 1; toJSON (): number { return 2 } }
    Object.setPrototypeOf(Detached.prototype, null)
    for (const types of [undefined, { T: ["a"] }]) {
      expect(encodings(new Named(), types)).toStrictEqual([1, 1, 1])
      expect(encodings(new Marked(), types)).toStrictEqual([3, 3, 3])
      expect(encodings(new Detached(), types)).toStrictEqual([2, 2, 2])
    }
    for (const types of [{ Named }, { Detached }]) {
      const v = types.Named === undefined ? new Detached() : new Named()
      const expected = JSON.parse(JSON.stringify(v)) as unknown
      expect(decodeValue(encodeValue(v, { types }), { types })).toBe(expected)
      expect(new PatchDecoder().decodeState(new PatchEncoder({ types }).reset({ v }))).toStrictEqual({ v: expected })
    }
  })

  test("the marks are read from own data properties: an accessor is not one, also with a value inherited by descriptors", () => {
    const P = Object.create(null) as Record<string, unknown>
    const Ctor = function (): void {}
    Object.defineProperty(Ctor, "name", { value: "Object" })
    Ctor.prototype = P
    for (const key of ["constructor", "hasOwnProperty", "isPrototypeOf"]) { Object.defineProperty(P, key, { get: () => Ctor }) }
    Object.defineProperty(P, "toJSON", { value: () => "called" })
    const v = Object.assign(Object.create(P) as object, { a: 1 })
    // a descriptor object inherits from Object.prototype: an accessor's descriptor would show this `value`
    Object.defineProperty(Object.prototype, "value", { value: Ctor, configurable: true, writable: true })
    let out: unknown
    try {
      out = decodeValue(new PatchEncoder().encodeValue(v))
    } finally {
      delete (Object.prototype as Record<string, unknown>)["value"]
    }
    expect(out).toBe("called")
  })

  test("a toJSON getter on Object.prototype is not read for instances of a declared class: the bytes are those without it", () => {
    class D { public a = 1 }
    const types = { D }
    const encodeAll = (): Uint8Array[] => {
      const enc = new PatchEncoder({ types })
      return [enc.reset({ d: new D() }), enc.snapshot({ d: new D() }), new PatchEncoder({ types }).encodeValue(new D())]
    }
    const clean = encodeAll()
    let reads = 0
    Object.defineProperty(Object.prototype, "toJSON", { get: () => { reads++; return () => "P" }, configurable: true })
    let polluted: Uint8Array[]
    try {
      polluted = encodeAll()
    } finally {
      delete (Object.prototype as Record<string, unknown>)["toJSON"]
    }
    expect(reads).toBe(0)
    expect(polluted.map(hex)).toStrictEqual(clean.map(hex))
  })
})

describe("an object that rule 2 applies to, whose toJSON gives no function or gives an object with a toJSON", () => {
  // a toJSON getter on the prototype that gives no function: JSON.stringify writes the object's keys
  class N { public a = 1; public b = 2; get toJSON (): unknown { return undefined } }
  // the same class without the getter (same name and props: the same type table)
  const Control = class N { public a = 1; public b = 2 }
  class U { public a = 1; get toJSON (): unknown { return undefined } }
  class UControl { public a = 1 }
  // a getter named like a prop that an instance may lack: read only when the object is read as a whole (not partial)
  for (const C of [N, Control, U, UControl]) { Object.defineProperty(C.prototype, "b", { get: () => "from the prototype" }) }
  // Q comes first: an object typed by its keys gets Q, an instance typed by its class N
  const shapes = { Q: ["a", "b", "c"], R: ["a", "toJSON"] }
  /** own enumerable data properties (an assignment would call the prototype's getter "b") */
  const withKeys = (o: object, keys: Record<string, unknown>): object => {
    for (const [k, v] of Object.entries(keys)) { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }) }
    return o
  }
  const make = (C: new () => object, U: new () => object): Record<string, () => object> => ({
    declared: () => new C(),
    partial: () => { const o = new C() as Record<string, unknown>; delete o["b"]; return o },
    outside: () => withKeys(new C(), { c: 3 }),
    map: () => withKeys(new C(), { z: 3 }),
    undeclared: () => new U(),
    undeclaredFull: () => withKeys(new U(), { b: 2, c: 3 }),
    result: () => ({ toJSON: () => new C() }),
    plainSelf: () => ({ a: 1, toJSON () { return this } }),
  })
  const kinds = make(N, U)
  // plainSelf's control: the same keys, its toJSON not a function
  const controls = { ...make(Control, UControl), plainSelf: () => ({ a: 1, toJSON: undefined }) }

  test.each([true, false])("is typed by its class or its keys, not a map: the bytes are those of the same object without toJSON (codegen %s)", (codegen) => {
    const types = { Q: shapes.Q, N, R: shapes.R }
    const controlTypes = { Q: shapes.Q, N: Control, R: shapes.R }
    for (const [name, mk] of Object.entries(kinds)) {
      const ctl = controls[name as keyof typeof controls]
      const state = (f: () => object): object => ({ v: f(), l: Array.from({ length: COMPILE_AFTER + 1 }, f) })
      const enc = new PatchEncoder({ types, codegen })
      const control = new PatchEncoder({ types: controlTypes, codegen })
      expect(hex(enc.reset(state(mk))), name).toBe(hex(control.reset(state(ctl))))
      expect(hex(enc.snapshot(state(mk))), name).toBe(hex(control.snapshot(state(ctl))))
      expect(hex(enc.encode({ op: "add", path: "/l/-", value: mk() })), name).toBe(hex(control.encode({ op: "add", path: "/l/-", value: ctl() })))
      expect(hex(enc.encodeValue(mk())), name).toBe(hex(control.encodeValue(ctl())))
      expect(hex(encodeValue(mk(), { types })), name).toBe(hex(encodeValue(ctl(), { types: controlTypes })))
      expect(decodeValue(encodeValue(mk(), { types }), { types }), name).toStrictEqual(JSON.parse(JSON.stringify(mk())))
    }
    // the declared class is typed by its class: tag 0xA1 (type 1), 1, 2
    expect(hex(encodeValue(new N(), { types }))).toBe("a1" + "01" + "02")
  })
})
