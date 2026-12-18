import { describe, test, expect } from "vite-plus/test"
import { applyPatch } from "fast-json-patch"

import { PatchPack, PatchEncoder, PatchDecoder, encodeValue, decodeValue, type JsonPatch, type EncoderOptions } from "../src/index"
import { expectSameStats, clone, errorOf } from "./helpers"

const TYPES = {
  State: ["users", "objects"],
  User: ["name", "info"],
  Object: ["id", "name", "foo"],
}

const baseState = () => ({
  users: {
    "1": { name: "Foo" },
    "2": { name: "Baz" },
    "3": null,
    "foo": [1, 3, 4, 5, 7],
    "baz": { a: 1, b: 2, c: 3 },
  } as any,
  objects: [
    { id: 1, name: "obj1" },
    { id: 2, name: "obj2", foo: "Baz" },
    ["foo", "baz"],
    null,
    { x: 5, y: 7, z: 12 },
  ] as any[],
})

const expectedOf = (patch: JsonPatch): JsonPatch => {
  const expected: any = clone(patch)
  if (patch.op === "add" || expected.oldValue === undefined) { delete expected.oldValue }
  if (patch.op === "remove") { delete expected.value }
  return expected
}

/** server and clients in sync: every patch is applied to the server state, encoded, decoded by every client and applied to its state */
class Session {
  public server: PatchEncoder
  public state: any
  public clients: Array<{ dec: PatchDecoder, state: any }> = []

  constructor (types: EncoderOptions["types"], state: any, public codegen: boolean, options: EncoderOptions = {}) {
    this.server = new PatchEncoder({ types, codegen, ...options })
    this.state = clone(state)
    this.server.reset(this.state)
    this.join()
  }

  public join (dec = new PatchDecoder({ codegen: this.codegen }), types = true) {
    const encoded = this.server.snapshot(this.state, { types })
    const client = { dec, state: dec.decodeState<any>(encoded) }
    expect(client.state).toStrictEqual(this.state)
    expectSameStats(dec, this.server)
    this.clients.push(client)
    return client
  }

  public apply (patch: JsonPatch | JsonPatch[]) {
    const list = Array.isArray(patch) ? patch : [patch]
    const encoded = this.server.encode(clone(patch))
    applyPatch(this.state, clone(list))
    const expected = list.map(expectedOf)
    for (const client of this.clients) {
      const decoded = client.dec.decode(encoded)
      expect(decoded).toStrictEqual(expected)
      applyPatch(client.state, decoded)
      expect(client.state).toStrictEqual(this.state)
      expectSameStats(client.dec, this.server)
    }
    return encoded
  }
}

// the typed session example itself is pinned byte for byte in spec.test.ts
describe("the typed session example through the deprecated PatchPack wrapper", () => {
  const state: any = {
    clients: {
      "1": { name: "Foo" },
      "2": { name: "Baz", info: "FooBaz" },
    },
    objects: [
      { id: 1, name: "Foo" },
      { id: 2, name: "Foo", foo: "Baz" },
    ],
    foo: {
      baz: false,
    },
  }

  test("encoded sizes and decoded values", () => {
    const ppServer = new PatchPack({
      State: ["clients", "objects", "foo"],
      Client: ["name", "info"],
      Object: ["id", "name", "foo"],
      Foo: ["baz"],
    })
    const ppClient = new PatchPack()
    const encodedStateWithTypes = ppServer.encodeState(state)
    expect(encodedStateWithTypes.length).toBe(122)
    expect(ppServer.encodeState(state, false).length).toBe(58)
    expect(ppClient.decodeState(encodedStateWithTypes)).toStrictEqual(state)

    const patch1 = { op: "add", path: "/clients/3", value: { name: "FooBaz", info: "test" } } as const
    const encodedPatch1 = ppServer.encodePatch(patch1)
    expect(encodedPatch1.length).toBe(17)
    expect(ppClient.decodePatch(encodedPatch1)).toStrictEqual(patch1)

    const patch2 = { op: "replace", path: "/foo/baz", value: true } as const
    const encodedPatch2 = ppServer.encodePatch(patch2)
    expect(encodedPatch2.length).toBe(3)
    expect(ppClient.decodePatch(encodedPatch2)).toStrictEqual(patch2)

    expect(ppServer.decode(ppServer.encode({ id: 1, name: "x" }))).toStrictEqual({ id: 1, name: "x" })
    expect(PatchPack.decode(PatchPack.encode({ id: 1, name: "x" }))).toStrictEqual({ id: 1, name: "x" })
    expect(ppServer.encodePatch({ op: "replace", path: "/foo/baz", value: false }, false).length).toBe(3)
  })

  test("encodePatch before encodeState", () => {
    expect(() => new PatchPack().encodePatch({ op: "add", path: "/a", value: 1 }))
      .toThrow("Cannot encode patch: no session")
  })
})

describe.each([true, false])("codegen: %s", (codegen) => {
  const pp = (types?: EncoderOptions["types"]) => ({ enc: new PatchEncoder({ types, codegen }), dec: new PatchDecoder({ codegen }) })
  const roundTrip = (state: any, types?: EncoderOptions["types"]) => {
    const { enc, dec } = pp(types)
    return dec.decodeState<any>(enc.reset(state))
  }

  describe("encode / decode state", () => {
    test("typed objects, maps, arrays, nulls and primitives", () => {
      const state = baseState()
      const { enc, dec } = pp(TYPES)
      expect(dec.decodeState(enc.reset(state))).toStrictEqual(state)
      expect(dec.stats).toStrictEqual(enc.stats)
      expect(enc.stats.types).toBe(3)
    })

    test("typed object with props in other order and missing props", () => {
      const state = { a: { info: "x", name: "y" }, b: { age: 3 }, c: { info: null }, d: { name: undefined, age: 1 } }
      const decoded = roundTrip(state, { User: ["name", "info", "age"] })
      expect(decoded).toStrictEqual({ a: { info: "x", name: "y" }, b: { age: 3 }, c: { info: null }, d: { age: 1 } })
      expect(Object.keys(decoded.d)).toStrictEqual(["age"])
      expect(Object.keys(decoded.a)).toStrictEqual(["name", "info"])
    })

    test("undefined props are absent: same bytes with or without them", () => {
      const a = new PatchEncoder({ types: { User: ["name", "info", "age"] }, codegen }).reset({ name: "a" }, { types: false })
      const b = new PatchEncoder({ types: { User: ["name", "info", "age"] }, codegen }).reset({ name: "a", info: undefined, age: undefined }, { types: false })
      expect(b).toStrictEqual(a)
    })

    test("defined falsy props of typed object are decoded", () => {
      const state = { a: 0, b: "", c: false, d: null, e: [] }
      expect(roundTrip(state, { T: ["a", "b", "c", "d", "e"] })).toStrictEqual(state)
    })

    test("empty object is a map, not the first type", () => {
      const session = new Session(TYPES, { users: {}, objects: [] }, codegen)
      session.apply({ op: "add", path: "/users/x", value: 1 })
      session.apply({ op: "add", path: "/users/y", value: { name: "y" } })
    })

    test("class types", () => {
      class Point {
        public x = 1
        public y = 2
      }
      class Line {
        public a = new Point()
        public b = new Point()
      }
      const enc = new PatchEncoder({ types: { Line, Point, XY: ["x", "y"] }, codegen })
      const dec = new PatchDecoder({ codegen })
      const state = { lines: [new Line(), new Line()], xy: { x: 1, y: 1 } }
      const decoded = dec.decodeState<any>(enc.reset(state))
      expect(decoded).toStrictEqual(JSON.parse(JSON.stringify(state)))
      expect(decoded.lines[0]).not.toBeInstanceOf(Line)
      // the class keeps its name ("Line", not the key) and typed props are paths of the type
      const patch = dec.decode(enc.encode({ op: "replace", path: "/lines/0/a/x", value: 5 }))
      expect(patch).toStrictEqual([{ op: "replace", path: "/lines/0/a/x", value: 5 }])
      expect(() => enc.encode({ op: "replace", path: "/lines/0/c", value: 5 })).toThrow("Cannot encode patch: path not found: /lines/0/c")
    })

    test("root values of any kind", () => {
      for (const state of [null, 5, "str", true, [1, [2, { a: 3 }]], {}, undefined, -1.5]) {
        expect(roundTrip(state)).toStrictEqual(state)
      }
    })

    test("Date, binary and undefined values", () => {
      const state = { date: new Date(1000), bad: new Date(NaN), buf: new Uint8Array([1, 2]), ab: new Uint16Array([1]).buffer, view: new DataView(new Uint8Array([7, 8, 9]).buffer, 1), list: [undefined, 1], u: undefined }
      const decoded = roundTrip(state)
      expect(decoded.date).toStrictEqual(new Date(1000))
      expect(decoded.bad).toBeInstanceOf(Date)
      expect(decoded.bad.getTime()).toBeNaN()
      expect(decoded.buf).toStrictEqual(new Uint8Array([1, 2]))
      expect(decoded.ab).toStrictEqual(new Uint8Array([1, 0]))
      expect(decoded.view).toStrictEqual(new Uint8Array([8, 9]))
      expect(decoded.list).toStrictEqual([undefined, 1])
      expect("u" in decoded).toBe(false)
    })

    test("functions and symbols are undefined, bigint fails", () => {
      expect(roundTrip({ f: () => 1, s: Symbol("s"), a: [() => 1] })).toStrictEqual({ a: [undefined] })
      expect(() => new PatchEncoder().reset({ b: 1n })).toThrow("Cannot encode value: bigint is not supported")
    })

    test("toJSON values", () => {
      const value = { toJSON: () => ({ a: [1] }) }
      expect(roundTrip({ v: value })).toStrictEqual({ v: { a: [1] } })
      expect(roundTrip({ v: value }, TYPES)).toStrictEqual({ v: { a: [1] } })
      class Money { constructor (public cents = 0) {} toJSON () { return this.cents / 100 } }
      expect(roundTrip({ m: new Money(150), n: new Money(1) })).toStrictEqual({ m: 1.5, n: 0.01 })
      // a toJSON key that is not a function is data
      expect(roundTrip({ v: { toJSON: 1 } })).toStrictEqual({ v: { toJSON: 1 } })
    })

    test("__proto__ keys stay own properties", () => {
      const state = JSON.parse('{"m":{"__proto__":{"polluted":1}}}')
      const decoded = roundTrip(state)
      expect(decoded).toStrictEqual(state)
      expect(Object.getPrototypeOf(decoded.m)).toBe(Object.prototype)
      expect(decoded.m.polluted).toBeUndefined()
    })

    test("typed prop named __proto__ stays own property", () => {
      const state = JSON.parse('{"__proto__":{"a":1}}')
      const decoded = roundTrip(state, { P: ["__proto__"] })
      expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype)
      expect(decoded).toStrictEqual(state)
    })

    test("without types - client knows types", () => {
      const state = baseState()
      const enc = new PatchEncoder({ types: TYPES, codegen })
      const withTypes = enc.reset(state)
      const encoded = enc.snapshot(state, { types: false })
      expect(encoded.length).toBeLessThan(withTypes.length)
      expect(new PatchDecoder({ types: TYPES, codegen }).decodeState(encoded)).toStrictEqual(state)
    })

    test("without types - client without types cannot decode typed nodes", () => {
      const enc = new PatchEncoder({ types: TYPES, codegen })
      expect(() => new PatchDecoder().decodeState(enc.reset(baseState(), { types: false }))).toThrow("Cannot decode state: the encoder declares other types or strings than this decoder")
    })

    test("decodeState twice replaces the schema", () => {
      const server1 = new PatchEncoder({ types: TYPES, codegen })
      const server2 = new PatchEncoder({ types: TYPES, codegen })
      const client = new PatchDecoder({ codegen })
      client.decodeState(server1.reset(baseState()))
      const state = { users: { "5": { name: "A" } }, objects: [] }
      expect(client.decodeState(server2.reset(state))).toStrictEqual(state)
      expect(client.stats).toStrictEqual(server2.stats)
      // node ids of the first state do not resolve in the second one
      expect(() => client.decode(server1.encode({ op: "replace", path: "/users/baz/a", value: 1 })))
        .toThrow("unknown node")
    })

    test("snapshot after patches is consistent for new clients (late join)", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "add", path: "/users/0", value: { name: "Zero" } })
      session.apply({ op: "remove", path: "/users/2" })
      session.apply({ op: "add", path: "/users/2", value: { name: "Two" } })
      session.apply({ op: "add", path: "/users/10", value: [] })
      session.apply({ op: "add", path: "/objects/0", value: { id: 0 } })
      session.apply({ op: "remove", path: "/users/baz" })
      const late = session.join()
      expect(late.state).toStrictEqual(session.state)
      session.apply({ op: "replace", path: "/users/2/name", value: "2" })
      session.apply({ op: "replace", path: "/users/10", value: { name: "Ten" } })
      session.apply({ op: "remove", path: "/users/0" })
      session.apply({ op: "replace", path: "/objects/1/name", value: "n" })
      session.apply({ op: "replace", path: "/users/1", value: 1 })
      session.apply({ op: "add", path: "/users/new", value: { m: { a: 1 } } })
      session.join()
      session.apply({ op: "add", path: "/users/new2", value: { m: { a: 2 } } })
      expect(session.clients.length).toBe(3)
    })

    test("snapshot is read-only and repeatable", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "add", path: "/users/7", value: { name: "Seven" } })
      const stats = session.server.stats
      const a = session.server.snapshot(session.state)
      expect(session.server.snapshot(session.state)).toStrictEqual(a)
      expect(session.server.stats).toStrictEqual(stats)
      session.join()
      session.apply({ op: "replace", path: "/users/7/name", value: "7" })
      session.apply({ op: "remove", path: "/users/1" })
    })

    test("snapshot fails for values out of schema", () => {
      const server = new PatchEncoder({ types: TYPES, codegen })
      server.snapshot({ m: { a: 1 }, l: [], t: { name: "x" }, p: 1 })
      expect(() => server.snapshot({ m: { a: 1, b: 2 }, l: [], t: { name: "x" }, p: 1 })).toThrow(`Cannot encode snapshot: key "b" is not in the schema on path /m`)
      expect(() => server.snapshot({ m: { a: 1 }, l: [{ a: 1 }], t: { name: "x" }, p: 1 })).toThrow("Cannot encode snapshot: array length differs from the schema on path /l")
      expect(() => server.snapshot({ m: { a: 1 }, l: {}, t: { name: "x" }, p: 1 })).toThrow("Cannot encode snapshot: the state differs from the schema on path /l")
      expect(() => server.snapshot({ m: [], l: [], t: { name: "x" }, p: 1 })).toThrow("Cannot encode snapshot: the state differs from the schema on path /m")
      expect(() => server.snapshot({ m: 1, l: [], t: { name: "x" }, p: 1 })).toThrow("Cannot encode snapshot: the state differs from the schema on path /m")
      expect(() => server.snapshot({ m: { a: 1 }, l: [], t: { name: {} }, p: 1 })).toThrow("Cannot encode snapshot: the state differs from the schema on path /t/name")
      expect(new PatchDecoder().decodeState(server.snapshot({ m: { a: 1 }, l: [], t: { name: "x" }, p: new Date(2) }))).toStrictEqual({ m: { a: 1 }, l: [], t: { name: "x" }, p: new Date(2) })
      expect(() => server.snapshot({ m: { a: 1 }, l: [], t: { name: "x" }, p: {} })).toThrow("Cannot encode snapshot: the state differs from the schema on path /p")
      expect(() => server.snapshot(5)).toThrow("Cannot encode snapshot: the state differs from the schema on path ")
      // a missing map key is undefined, which is absent: the schema's value is present
      expect(() => server.snapshot({ m: {}, l: [], t: { name: "x" }, p: 1 })).toThrow("Cannot encode snapshot: the state differs from the schema on path /m/a")
      // a value replaced by its toJSON result in the schema is replaced again
      expect(new PatchDecoder().decodeState(server.snapshot({ m: { a: 1 }, l: [], t: { name: "x" }, p: { toJSON: () => 1 } }))).toStrictEqual({ m: { a: 1 }, l: [], t: { name: "x" }, p: 1 })
      const server2 = new PatchEncoder({ codegen })
      server2.reset({ d: new Date(5), m: { toJSON: () => ({ a: 1 }) } })
      expect(() => server2.snapshot({ d: {}, m: { a: 1 } })).toThrow("Cannot encode snapshot: the state differs from the schema on path /d")
      expect(new PatchDecoder().decodeState(server2.snapshot({ d: new Date(6), m: { toJSON: () => ({ a: 2 }) } }))).toStrictEqual({ d: new Date(6), m: { a: 2 } })
      class Money { constructor (public cents = 0) {} toJSON () { return { cents: this.cents } } }
      server2.reset({ m: new Money(1) })
      expect(new PatchDecoder().decodeState(server2.snapshot({ m: new Money(2) }))).toStrictEqual({ m: { cents: 2 } })
    })

    test("value that does not fit existing typed node", () => {
      const server = new PatchEncoder({ types: TYPES, codegen })
      const state: any = { users: { "1": { name: "a" } }, objects: [] }
      server.reset(state)
      const decoded = { users: { "1": { name: "a" } }, objects: [] }
      state.users["1"].info = undefined
      expect(new PatchDecoder().decodeState(server.snapshot(state))).toStrictEqual(decoded)
      state.users["1"].foo = undefined
      expect(new PatchDecoder().decodeState(server.snapshot(state))).toStrictEqual(decoded)
      state.users["1"].foo = 1
      expect(() => server.snapshot(state)).toThrow(`Cannot encode snapshot: property "foo" is not in type "User"`)
    })

    test("too large array", () => {
      const sparse: any[] = []
      sparse.length = 20
      expect(() => new PatchEncoder({ maxArrayLength: 10 }).reset({ sparse })).toThrow("exceeds maxArrayLength")
      expect(() => new PatchEncoder({ maxArrayLength: 10 }).encodeValue(sparse)).toThrow("exceeds maxArrayLength")
      const big: any[] = []
      big.length = 2 ** 32 - 1
      expect(() => new PatchEncoder().reset(big)).toThrow("exceeds maxArrayLength")
    })
  })

  describe("patches on typed object props", () => {
    test("add, replace and remove props", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "add", path: "/users/1/info", value: "info" })
      session.apply({ op: "replace", path: "/users/1/name", value: { first: "F" } })
      session.apply({ op: "replace", path: "/users/1/name/first", value: "G" })
      session.apply({ op: "add", path: "/users/1/name", value: ["F", "G"] })
      session.apply({ op: "replace", path: "/users/1/name/0", value: "H" })
      session.apply({ op: "remove", path: "/users/1/name" })
      session.apply({ op: "remove", path: "/users/1/info" })
      session.apply({ op: "replace", path: "/objects/1/foo", value: null })
      session.apply({ op: "replace", path: "/objects/0/id", value: 0 })
      session.apply({ op: "replace", path: "/objects/0/name", value: "" })
    })

    test("prop out of type cannot be added", () => {
      const session = new Session(TYPES, baseState(), codegen)
      expect(() => session.server.encode({ op: "add", path: "/users/1/foo", value: 1 }))
        .toThrow("Cannot encode patch: path not found: /users/1/foo")
    })

    test("types with more than 16 props", () => {
      const props = Array.from({ length: 20 }, (_, i) => "p" + i)
      const session = new Session({ T: props }, { t: Object.fromEntries(props.map((p, i) => [p, i])) }, codegen)
      session.apply({ op: "replace", path: "/t/p17", value: "x" })
      session.apply({ op: "replace", path: "/t/p3", value: { a: 1 } })
      expect(() => session.server.encode({ op: "replace", path: "/t/q", value: 1 })).toThrow("path not found")
    })
  })

  describe("patches on maps", () => {
    test("add new keys, replace and remove them", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "add", path: "/users/4", value: { name: "Abc" } })
      session.apply({ op: "replace", path: "/users/4", value: { name: "Def" } })
      session.apply({ op: "replace", path: "/users/4/name", value: "Ghi" })
      session.apply({ op: "add", path: "/users/5", value: 5 })
      session.apply({ op: "replace", path: "/users/5", value: 6 })
      session.apply({ op: "remove", path: "/users/4" })
      session.apply({ op: "remove", path: "/users/5" })
      session.apply({ op: "add", path: "/users/4", value: [{ name: "x" }] })
      session.apply({ op: "replace", path: "/users/4/0/name", value: "y" })
    })

    test("add existing key replaces value", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "add", path: "/users/1", value: { name: "New" } })
      session.apply({ op: "add", path: "/users/baz", value: [1] })
      session.apply({ op: "add", path: "/users/baz/0", value: 0 })
      session.apply({ op: "replace", path: "/users/1/name", value: "x" })
      session.join()
      expect(Object.keys(session.clients[1].state.users)).toStrictEqual(["1", "2", "3", "foo", "baz"])
    })

    test("removed keys keep slots in sync; re-added keys go last", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "remove", path: "/users/1" })
      session.apply({ op: "remove", path: "/users/3" })
      session.apply({ op: "replace", path: "/users/baz/b", value: 20 })
      session.apply({ op: "replace", path: "/users/2", value: { name: "two" } })
      session.apply({ op: "remove", path: "/users/baz/a" })
      session.apply({ op: "replace", path: "/users/baz/c", value: 30 })
      session.apply({ op: "add", path: "/users/1", value: { name: "one" } })
      session.apply({ op: "replace", path: "/users/1/name", value: "1" })
      session.apply({ op: "remove", path: "/users/foo" })
      session.apply({ op: "add", path: "/users/foo", value: [] })
      const late = session.join()
      expect(Object.keys(late.state.users)).toStrictEqual(["1", "2", "baz", "foo"])
      session.apply({ op: "replace", path: "/users/1/name", value: "one" })
      session.apply({ op: "add", path: "/users/foo/0", value: "one" })
    })

    test("replace and remove of map key added by patch", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "add", path: "/users/9", value: 9 })
      session.apply({ op: "replace", path: "/users/9", value: { name: "Nine" } })
      session.apply({ op: "remove", path: "/users/9" })
    })

    test("empty string key", () => {
      const session = new Session(undefined, { m: {} }, codegen)
      session.apply({ op: "add", path: "/m/", value: { a: 1 } })
      session.apply({ op: "replace", path: "/m//a", value: 2 })
      session.apply({ op: "replace", path: "/m/", value: 3 })
      session.apply({ op: "remove", path: "/m/" })
      session.apply({ op: "add", path: "/", value: 1 })
    })

    test("replace or remove of missing key fails", () => {
      const session = new Session(TYPES, baseState(), codegen)
      expect(() => session.server.encode({ op: "replace", path: "/users/9", value: 1 }))
        .toThrow("Cannot encode patch: path not found: /users/9")
      expect(() => session.server.encode({ op: "remove", path: "/users/9" }))
        .toThrow("Cannot encode patch: path not found: /users/9")
    })

    test("keys with / and ~ are escaped in paths (RFC 6901)", () => {
      const session = new Session(undefined, { m: { "a/b": 1, "c~d": 2, "~1": { "x/": 1 } } }, codegen)
      session.apply({ op: "replace", path: "/m/a~1b", value: 3 })
      session.apply({ op: "replace", path: "/m/c~0d", value: 4 })
      session.apply({ op: "replace", path: "/m/~01/x~1", value: 5 })
      session.apply({ op: "add", path: "/m/e~1f~0", value: { "/": "~" } })
      session.apply({ op: "replace", path: "/m/e~1f~0/~1", value: 1 })
      session.apply({ op: "remove", path: "/m/a~1b" })
      session.join()
      expect(() => session.server.encode({ op: "add", path: "/m/a~2", value: 1 })).toThrow("Cannot encode patch: path not found: /m/a~2")
      expect(() => session.server.encode({ op: "add", path: "/m/~/x", value: 1 })).toThrow("Cannot encode patch: path not found: /m/~/x")
    })

    test("keys with / and ~ in typed props", () => {
      const session = new Session({ T: ["a/b", "c~d"] }, { t: { "a/b": 1, "c~d": { x: 1 } } }, codegen)
      session.apply({ op: "replace", path: "/t/a~1b", value: 2 })
      session.apply({ op: "replace", path: "/t/c~0d/x", value: 2 })
      expect(() => session.server.encode({ op: "replace", path: "/t/a~3", value: 1 })).toThrow("path not found")
    })

    test("repeated keys are sent once per session (key table)", () => {
      const session = new Session(undefined, { m: {} }, codegen)
      const first = session.apply({ op: "add", path: "/m/a", value: { title: 1, done: true } })
      const second = session.apply({ op: "add", path: "/m/b", value: { title: 2, done: false } })
      expect(second.length).toBeLessThan(first.length - 8)
      session.join()
      session.apply({ op: "add", path: "/m/c", value: { title: 3, done: false } })
      session.apply({ op: "remove", path: "/m/a", oldValue: { title: 1, done: true } })
      session.apply({ op: "remove", path: "/m/b", oldValue: { title: 2, done: false, x: 1 } })
      session.apply({ op: "replace", path: "/m/c", value: { title: 4 } })
      session.join()
      session.apply({ op: "add", path: "/m/a", value: 1 })
      expect(session.server.stats.keys).toBe(4)
    })

    test("key table limits: long keys and maxKeys", () => {
      const long = "k".repeat(65)
      const session = new Session(undefined, { m: {} }, codegen, { maxKeys: 2 })
      session.apply({ op: "add", path: "/m/" + long, value: 1 })
      session.apply({ op: "add", path: "/m/a", value: { b: 1, c: 2, d: 3 } })
      expect(session.server.stats.keys).toBe(2)
      session.join()
      session.apply({ op: "add", path: "/m/e", value: { b: 2 } })
      const off = new Session(undefined, { m: {} }, codegen, { maxKeys: 0 })
      off.apply({ op: "add", path: "/m/a", value: { a: 1 } })
      expect(off.server.stats.keys).toBe(0)
    })

    test("maps compact after many removes", () => {
      const users = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["u" + i, { name: "n" + i, tags: [i] }]))
      const session = new Session(TYPES, { users, objects: [] }, codegen)
      for (let i = 0; i < 30; i += 2) {
        session.apply({ op: "remove", path: `/users/u${i}` })
      }
      session.join()
      for (let i = 1; i < 30; i += 2) {
        session.apply({ op: "remove", path: `/users/u${i}` })
        if (i === 15) { session.join() }
      }
      session.apply({ op: "replace", path: "/users/u35/tags/0", value: 1 })
      session.apply({ op: "add", path: "/users/u0", value: { name: "again" } })
      session.join()
      expect(Object.keys(session.clients[3].state.users).slice(-2)).toStrictEqual(["u39", "u0"])
    })
  })

  describe("patches on arrays", () => {
    test("replace and remove at index 0", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "replace", path: "/objects/0", value: { id: 10 } })
      session.apply({ op: "replace", path: "/objects/0/id", value: 11 })
      session.apply({ op: "replace", path: "/users/foo/0", value: 0 })
      session.apply({ op: "remove", path: "/objects/0" })
      session.apply({ op: "remove", path: "/users/foo/0" })
    })

    test("insert shifts next items", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "add", path: "/objects/0", value: { id: 0, name: "obj0" } })
      session.apply({ op: "add", path: "/objects/2", value: "str" })
      session.apply({ op: "replace", path: "/objects/0/name", value: "first" })
      session.apply({ op: "replace", path: "/objects/1/name", value: "second" })
      session.apply({ op: "replace", path: "/objects/3/foo", value: "third" })
      session.apply({ op: "replace", path: "/objects/4/1", value: "fourth" })
      session.apply({ op: "replace", path: "/objects/6/z", value: 0 })
      session.apply({ op: "add", path: "/objects/7", value: { id: 7 } })
      session.apply({ op: "replace", path: "/objects/7/id", value: 77 })
      session.apply({ op: "replace", path: "/objects/7/id", value: 7 })
      // "-" appends; the decoded patch names the index
      const encoded = session.server.encode({ op: "add", path: "/objects/-", value: { id: 8 } })
      expect(session.clients[0].dec.decode(encoded)).toStrictEqual([{ op: "add", path: "/objects/8", value: { id: 8 } }])
      expect(() => session.server.encode({ op: "add", path: "/objects/-/id", value: 1 })).toThrow("Cannot encode patch: path not found: /objects/-/id")
    })

    test("remove shifts next items", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "remove", path: "/objects/1" })
      session.apply({ op: "replace", path: "/objects/1/0", value: "x" })
      session.apply({ op: "replace", path: "/objects/3/x", value: 50 })
      session.apply({ op: "remove", path: "/objects/2" })
      session.apply({ op: "replace", path: "/objects/2/y", value: 70 })
      session.apply({ op: "remove", path: "/objects/0" })
      session.apply({ op: "replace", path: "/objects/0/0", value: "y" })
      session.apply({ op: "remove", path: "/objects/1" })
    })

    test("nested arrays", () => {
      const session = new Session(undefined, { m: [[{ a: 1 }], [{ a: 2 }]] }, codegen)
      session.apply({ op: "add", path: "/m/0", value: [] })
      session.apply({ op: "add", path: "/m/0/0", value: { a: 0 } })
      session.apply({ op: "replace", path: "/m/2/0/a", value: 20 })
      session.apply({ op: "remove", path: "/m/1" })
      session.apply({ op: "replace", path: "/m/1/0/a", value: 21 })
    })

    test("long arrays: escaped indexes", () => {
      const session = new Session(undefined, { m: Array.from({ length: 40 }, (_, i) => ({ i })) }, codegen)
      session.apply({ op: "replace", path: "/m/14/i", value: 0 })
      session.apply({ op: "replace", path: "/m/15", value: 0 })
      session.apply({ op: "add", path: "/m/30", value: { i: 1 } })
      session.apply({ op: "remove", path: "/m/20" })
      session.apply({ op: "replace", path: "/m/39/i", value: "last" })
      session.join()
    })

    test("wrong array index fails", () => {
      const session = new Session(TYPES, baseState(), codegen)
      for (const path of ["/objects/01", "/objects/1.5", "/objects/a", "/objects/", "/objects/6", "/objects/1234567890123456"]) {
        expect(() => session.server.encode({ op: "add", path, value: 1 })).toThrow(`Cannot encode patch: array index out of range: ${path}`)
      }
      for (const path of ["/objects/-", "/objects/5"]) {
        expect(() => session.server.encode({ op: "replace", path, value: 1 })).toThrow(`Cannot encode patch: array index out of range: ${path}`)
      }
      expect(() => session.server.encode({ op: "replace", path: "/objects/9/x", value: 1 })).toThrow("Cannot encode patch: path not found: /objects/9/x")
      expect(() => session.server.encode({ op: "replace", path: "/objects/x/x", value: 1 })).toThrow("Cannot encode patch: path not found: /objects/x/x")
      expect(() => session.server.encode({ op: "replace", path: "/objects/3/x", value: 1 })).toThrow("Cannot encode patch: path not found: /objects/3/x")
    })
  })

  describe("reversible patches (oldValue)", () => {
    test("replace and remove with old values of any kind", () => {
      const session = new Session(TYPES, baseState(), codegen)
      session.apply({ op: "replace", path: "/users/1/name", value: "N", oldValue: "Foo" })
      session.apply({ op: "replace", path: "/users/1", value: { name: "A" }, oldValue: { name: "N" } })
      session.apply({ op: "replace", path: "/users/baz", value: [1, { b: 2 }], oldValue: { a: 1, b: 2, c: 3 } })
      session.apply({ op: "replace", path: "/users/baz/1/b", value: 3, oldValue: 2 })
      session.apply({ op: "replace", path: "/objects/0", value: { id: 1, name: "o" }, oldValue: { id: 1, name: "obj1" } })
      session.apply({ op: "replace", path: "/objects/0/name", value: "p", oldValue: "o" })
      session.apply({ op: "remove", path: "/objects/1", oldValue: { id: 2, name: "obj2", foo: "Baz" } })
      session.apply({ op: "replace", path: "/objects/1/1", value: "z", oldValue: "baz" })
      session.apply({ op: "remove", path: "/users/baz", oldValue: [1, { b: 3 }] })
      session.apply({ op: "replace", path: "/users/2", value: null, oldValue: { name: "Baz", d: new Date(1) } })
      session.apply({ op: "replace", path: "/users/1/name", value: "B", oldValue: undefined })
    })

    test("old value is not a part of schema", () => {
      const session = new Session(TYPES, baseState(), codegen)
      const before = session.server.stats.nodes
      session.apply({ op: "replace", path: "/users/1", value: 1, oldValue: { name: "Foo", info: [{ a: 1 }] } })
      // node of /users/1 removed, old value nodes are not created
      expect(session.server.stats.nodes).toBe(before - 1)
      expect(session.clients[0].dec.stats.nodes).toBe(before - 1)
    })

    test("oldValue of add is not encoded", () => {
      const server = new PatchEncoder({ codegen })
      const client = new PatchDecoder({ codegen })
      client.decodeState(server.reset({ a: 1 }))
      const patch = { op: "add", path: "/b", value: 2, oldValue: 1 } as const // not part of AddPatch: ignored
      const encoded = server.encode(patch)
      expect(client.decode(encoded)).toStrictEqual([{ op: "add", path: "/b", value: 2 }])
    })
  })

  describe("batches", () => {
    test("several ops in one message share the parent", () => {
      const session = new Session(TYPES, baseState(), codegen)
      const single = session.server.encode({ op: "replace", path: "/objects/0/name", value: "a" }).length
      session.clients[0].dec.decode(session.server.encode({ op: "replace", path: "/objects/0/name", value: "obj1" }))
      const batch = session.apply([
        { op: "replace", path: "/objects/0/name", value: "a" },
        { op: "replace", path: "/objects/0/id", value: 5 },
        { op: "add", path: "/objects/0/foo", value: "f" },
        { op: "add", path: "/users/x", value: { name: "x" } },
        { op: "replace", path: "/users/x/name", value: "y" },
        { op: "remove", path: "/objects/2" },
      ])
      expect(batch.length).toBeLessThan(single * 6)
      expect(session.server.encode([]).length).toBe(0)
      expect(session.clients[0].dec.decode(new Uint8Array(0))).toStrictEqual([])
    })
  })

  describe("errors", () => {
    test("encode before state", () => {
      expect(() => new PatchEncoder().encode({ op: "add", path: "/a", value: 1 }))
        .toThrow("Cannot encode patch: no session (call reset(state) first)")
      const enc = new PatchEncoder()
      enc.reset(5)
      expect(() => enc.encode({ op: "add", path: "/a", value: 1 })).toThrow("Cannot encode patch: the state is not an object or array")
    })

    test("path not found", () => {
      const session = new Session(TYPES, baseState(), codegen)
      expect(() => session.server.encode({ op: "add", path: "/users/x/name", value: 1 }))
        .toThrow("Cannot encode patch: path not found: /users/x/name")
      expect(() => session.server.encode({ op: "add", path: "/users/1/name/x", value: 1 }))
        .toThrow("Cannot encode patch: path not found: /users/1/name/x")
      expect(() => session.server.encode({ op: "add", path: "/users/1/nam/x", value: 1 }))
        .toThrow("Cannot encode patch: path not found: /users/1/nam/x")
    })

    test("unsupported operations", () => {
      const session = new Session(TYPES, baseState(), codegen)
      for (const op of ["move", "copy", "test"]) {
        expect(() => session.server.encode({ op, path: "/users/1", from: "/users/2" } as any))
          .toThrow(`Cannot encode patch: unsupported op "${op}"`)
      }
    })

    test("root replacement", () => {
      const session = new Session(TYPES, baseState(), codegen)
      expect(() => session.server.encode({ op: "replace", path: "", value: {} }))
        .toThrow("Cannot encode patch: the root cannot be replaced")
    })

    test("a path must start with a slash (RFC 6901)", () => {
      const session = new Session(TYPES, baseState(), codegen)
      expect(() => session.server.encode({ op: "replace", path: "users/1/name", value: "x" }))
        .toThrow('Cannot encode patch: a path must start with "/": users/1/name')
      session.apply({ op: "replace", path: "/users/1/name", value: "x" })
    })

    test("decode with unknown node", () => {
      const session = new Session(TYPES, baseState(), codegen)
      const encoded = session.server.encode({ op: "replace", path: "/users/1/name", value: "x" })
      expect(() => new PatchDecoder().decode(encoded)).toThrow("Cannot decode patch: no session (decode a snapshot first)")
      const other = new PatchDecoder()
      other.decodeState(new PatchEncoder().reset({ a: {} }))
      expect(() => other.decode(encoded)).toThrow("Cannot decode patch: unknown node 2")
    })

    test("snapshots and patches are not interchangeable", () => {
      const session = new Session(TYPES, baseState(), codegen)
      const snapshot = session.server.snapshot(session.state)
      const patch = session.server.encode({ op: "replace", path: "/users/1/name", value: "x" })
      expect(() => session.clients[0].dec.decode(snapshot)).toThrow("Cannot decode patch: the message is a snapshot")
      expect(() => new PatchDecoder().decodeState(patch)).toThrow("Cannot decode state: not a snapshot")
      expect(() => new PatchDecoder().decodeState(new Uint8Array(0))).toThrow("Cannot decode state: not a snapshot")
    })

    test("an error after a schema change poisons the encoder until reset", () => {
      const session = new Session(TYPES, baseState(), codegen)
      const server = session.server
      // path errors happen before any change: no poisoning
      expect(() => server.encode({ op: "replace", path: "/nope", value: 1 })).toThrow("path not found")
      session.apply({ op: "replace", path: "/users/1/name", value: "ok" })
      expect(() => server.encode([{ op: "replace", path: "/users/1/name", value: "x" }, { op: "replace", path: "/nope", value: 1 }])).toThrow("path not found")
      expect(() => server.encode({ op: "replace", path: "/users/1/name", value: "x" })).toThrow("call reset(state)")
      expect(() => server.snapshot(session.state)).toThrow("call reset(state)")
      expect(() => server.encode({ op: "replace", path: "/users/1/name", value: 1n })).toThrow("call reset(state)")
      const fresh = server.reset(session.state)
      expect(new PatchDecoder().decodeState(fresh)).toStrictEqual(session.state)
      const enc = new PatchEncoder()
      enc.reset({ a: 1 })
      expect(() => enc.encode({ op: "replace", path: "/a", value: 1n })).toThrow("bigint")
      expect(() => enc.encode({ op: "replace", path: "/a", value: 1 })).toThrow("call reset(state)")
    })

    test("a reset that fails poisons the encoder until a reset succeeds", () => {
      const enc = new PatchEncoder({ codegen })
      enc.reset({ a: 1 })
      // it failed after it had begun to replace the schema: the old one is gone, the new one is not complete
      errorOf(() => enc.reset({ a: 1, b: 1n }), "UNSUPPORTED")
      errorOf(() => enc.encode({ op: "replace", path: "/a", value: 2 }), "POISONED")
      errorOf(() => enc.snapshot({ a: 1 }), "POISONED")
      const dec = new PatchDecoder({ codegen })
      expect(dec.decodeState(enc.reset({ a: 1 }))).toStrictEqual({ a: 1 })
      expect(dec.decode(enc.encode({ op: "replace", path: "/a", value: 2 }))).toStrictEqual([{ op: "replace", path: "/a", value: 2 }])
    })

    test("a decode error after a schema change needs a new snapshot", () => {
      const session = new Session(TYPES, baseState(), codegen)
      const client = session.clients[0].dec
      const good = session.server.encode({ op: "replace", path: "/users/1", value: { name: "x" } })
      expect(() => client.decode(good.subarray(0, good.length - 2))).toThrow("malformed")
      expect(() => client.decode(good)).toThrow("request a new snapshot")
      client.decodeState(session.server.snapshot(session.state))
      expect(client.decode(session.server.encode({ op: "replace", path: "/users/1/name", value: "y" })))
        .toStrictEqual([{ op: "replace", path: "/users/1/name", value: "y" }])
    })
  })

  describe("large nodes", () => {
    test("large typed, map and array nodes", () => {
      const props = Array.from({ length: 20 }, (_, i) => "p" + i)
      const typed = Object.fromEntries(props.map((p, i) => [p, i]))
      const types: Record<string, string[]> = { T: props }
      for (let i = 0; i < 20; i++) { types["X" + i] = ["x" + i] }
      const state = {
        typed,
        x19: { x19: 1 },
        map: Object.fromEntries(Array.from({ length: 70000 }, (_, i) => ["k" + i, i])),
        list: new Array(70000).fill(1),
      }
      const session = new Session(types, state, codegen)
      session.apply({ op: "replace", path: "/map/k69999", value: "last" })
      session.apply({ op: "remove", path: "/map/k5" })
      session.apply({ op: "replace", path: "/list/69999", value: { x3: 1 } })
      session.apply({ op: "replace", path: "/x19/x19", value: { x19: 2 } })
    }) // heavy: about 1 s alone, longer under many concurrent suites
  })
})

describe("stats and values", () => {
  test("stats", () => {
    const enc = new PatchEncoder({ types: TYPES })
    enc.reset(baseState())
    // map keys of the state are in the session key table: users' 5, baz's 3 and the x/y/z map's 3
    expect(enc.stats).toStrictEqual({ nodes: 11, freeIds: 0, keys: 11, types: 3 })
    enc.encode({ op: "remove", path: "/users/baz" })
    expect(enc.stats).toStrictEqual({ nodes: 10, freeIds: 1, keys: 7, types: 3 })
    // oldValue in detached mode: toJSON, Date and typed values
    const dec = new PatchDecoder()
    dec.decodeState(enc.snapshot({ ...baseState(), users: { ...baseState().users, baz: undefined } }))
    const patch = { op: "remove", path: "/users/2", oldValue: { name: "x", t: { toJSON: () => [1] }, d: new Date(1) } } as const
    expect(dec.decode(enc.encode(patch))).toStrictEqual([{ op: "remove", path: "/users/2", oldValue: { name: "x", t: [1], d: new Date(1) } }])
  })

  test("encodeValue / decodeValue", () => {
    const value = { users: { "1": { name: "a" } }, list: [1, [2]], d: new Date(3) }
    expect(decodeValue(encodeValue(value))).toStrictEqual(value)
    const typed = encodeValue(value, { types: TYPES })
    expect(typed.length).toBeLessThan(encodeValue(value).length)
    expect(decodeValue(typed, { types: TYPES })).toStrictEqual(value)
    expect(() => decodeValue(typed)).toThrow("Cannot decode value: unknown type 1")
  })

  test("declared strings", () => {
    const strings = ["online", "away", "busy"]
    const session = new Session(TYPES, { users: { a: { name: "online" } }, objects: [] }, true, { strings })
    const b = session.apply({ op: "replace", path: "/users/a/name", value: "busy" })
    expect(b.length).toBe(4)
    session.apply({ op: "add", path: "/users/a/info", value: "a much longer string than any declared one" })
    // the client gets the strings with the types, or has them itself
    const snap = session.server.snapshot(session.state, { types: false })
    expect(new PatchDecoder({ types: TYPES, strings }).decodeState(snap)).toStrictEqual(session.state)
    expect(decodeValue(encodeValue(["away", "x"], { strings }), { strings })).toStrictEqual(["away", "x"])
    expect(() => decodeValue(encodeValue(["away"], { strings }))).toThrow("unknown declared string 1")
  })
})
