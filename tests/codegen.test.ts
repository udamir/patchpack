import { describe, test, expect, vi } from "vite-plus/test"

import { PatchEncoder, PatchDecoder } from "../src/index"
import { COMPILE_AFTER, MAX_CACHED, MAX_CACHED_PER_TABLE, MAX_CACHED_PER_PEER_TABLE, MAX_COMPILED_PROPS, MAX_COMPILED_PEER_JSON } from "../src/limits"
import { setFunctionFactory } from "../src/codegen"
import { MAX_DEPTH } from "../src/codec/tags"
import { bytes, hex, varint, errorOf, expectQuick, internals } from "./helpers"

// Generated per-type code: budgets, fallbacks, and equality with the interpreted code.
// Regression tests, named by the behaviour they pin.

describe("generated code on hostile type tables", () => {
  test("one-off types are not compiled, and one table cannot fill the shared cache", () => {
    const N = 2000
    const parts = [`f0 01 ${varint(N)}`]
    for (let i = 0; i < N; i++) { const name = Buffer.from("p" + i).toString("hex"); parts.push(`80 01 ${(0x80 | (name.length / 2)).toString(16)} ${name}`) }
    parts.push(`ca ${varint(N)}`)
    for (let i = 0; i < N; i++) { parts.push(i < 16 ? `${(0xa0 | i).toString(16)} 00` : `c9 ${varint(i)} 00`) }
    const message = bytes(parts.join(""))
    let dec = new PatchDecoder({ codegen: true })
    // a fresh decoder per try: a decoder that has seen the table reuses it
    expectQuick(() => { dec = new PatchDecoder({ codegen: true }); dec.decodeState(message) })
    const types = internals(dec).types
    expect(types.every((t: any) => t.decode === null)).toBe(true)
  })

  test("a table sent by a peer generates at most its small budget, a declared table its larger one; the rest stays interpreted", () => {
    // props no other test uses: every decode function is new to the shared cache
    const many: Record<string, string[]> = {}
    const N = MAX_CACHED_PER_PEER_TABLE + MAX_CACHED_PER_TABLE + 10
    for (let i = 0; i < N; i++) { many["T" + i] = ["budget" + i] }
    const enc = new PatchEncoder({ types: many, codegen: false })
    const state = Object.keys(many).map((_, i) => Array.from({ length: COMPILE_AFTER + 1 }, () => ({ ["budget" + i]: i })))
    const snapshot = enc.reset(state)
    const compiled = (d: PatchDecoder): number => internals(d).types.filter((t: any) => t.decode !== null).length
    const peer = new PatchDecoder({ codegen: true })
    expect(peer.decodeState(snapshot)).toStrictEqual(state)
    expect(compiled(peer)).toBe(MAX_CACHED_PER_PEER_TABLE)
    expect(internals(peer).types[MAX_CACHED_PER_PEER_TABLE].interpreted).toBe(true)
    // the same declarations on the decoder: its own budget (the peer's functions are cache hits)
    const own = new PatchDecoder({ codegen: true, types: many })
    expect(own.decodeState(enc.snapshot(state, { types: false }))).toStrictEqual(state)
    expect(compiled(own)).toBe(MAX_CACHED_PER_TABLE + MAX_CACHED_PER_PEER_TABLE)
    expect(internals(own).types[0].budget.left).toBe(0)
    expect(internals(own).types[N - 1].interpreted).toBe(true)
  })

  test("tables sent by peers share one process-wide budget: many hostile snapshots leave room for declared types", async () => {
    // fresh modules: a cache and a peer budget of their own
    vi.resetModules()
    try {
      const { PatchEncoder: Encoder, PatchDecoder: Decoder } = await import("../src/index")
      const { cachedFunctions: cached } = await import("../src/codegen")
      const { MAX_CACHED_FOR_PEERS: forPeers } = await import("../src/limits")
      const dec = new Decoder({ codegen: true })
      // each snapshot: a new table of MAX_CACHED_PER_PEER_TABLE one-prop types, each used often enough to compile
      const tables = forPeers / MAX_CACHED_PER_PEER_TABLE + 2
      for (let s = 0; s < tables; s++) {
        const types: Record<string, string[]> = {}
        for (let t = 0; t < MAX_CACHED_PER_PEER_TABLE; t++) { types["T" + t] = ["peer" + s + "_" + t] }
        const state = Object.values(types).flatMap(([p]) => Array.from({ length: COMPILE_AFTER + 1 }, () => ({ [p]: 1 })))
        expect(dec.decodeState(new Encoder({ types, codegen: false }).reset(state))).toStrictEqual(state)
      }
      expect(cached()).toBe(forPeers)
      // a codec with declared types still generates its code
      const enc = new Encoder({ types: { User: ["id", "name"] }, codegen: true })
      const users = Array.from({ length: COMPILE_AFTER + 2 }, (_, i) => ({ id: i, name: "u" }))
      expect(new Decoder({ types: { User: ["id", "name"] } }).decodeState(enc.reset(users, { types: false }))).toStrictEqual(users)
      expect(internals(enc).types[0].create).not.toBe(null)
      expect(cached()).toBeGreaterThan(forPeers)
    } finally {
      vi.resetModules()
    }
  })

  test("a full shared cache generates nothing more: new types stay interpreted", async () => {
    // fresh modules: a cache of its own, filled here
    vi.resetModules()
    try {
      const { PatchEncoder: Encoder, PatchDecoder: Decoder } = await import("../src/index")
      const { cachedFunctions: cached } = await import("../src/codegen")
      for (let k = 0; cached() < MAX_CACHED; k++) {
        // a declared table per round, within its budget
        const part: Record<string, string[]> = {}
        for (let i = 0; i < MAX_CACHED_PER_TABLE; i++) { part["F" + i] = ["full" + k + "_" + i] }
        const values = Object.values(part).map(([p]) => Array.from({ length: COMPILE_AFTER + 1 }, () => ({ [p]: 1 })))
        // without types in the snapshot: the decoder's own table (a table in the snapshot would be a peer's)
        new Decoder({ codegen: true, types: part }).decodeState(new Encoder({ types: part, codegen: false }).reset(values, { types: false }))
      }
      const enc = new Encoder({ types: { Late: ["late"] }, codegen: true })
      const value = Array.from({ length: COMPILE_AFTER + 2 }, () => ({ late: 1 }))
      expect(new Decoder().decodeState(enc.reset(value))).toStrictEqual(value)
      expect(internals(enc).types[0].create).toBe(null)
      expect(internals(enc).types[0].interpreted).toBe(true)
      expect(cached()).toBe(MAX_CACHED)
    } finally {
      vi.resetModules()
    }
  })
})

describe("generated code keeps no long prop names of a peer's types", () => {
  test("a peer's type whose props are longer than MAX_COMPILED_PEER_JSON as JSON stays interpreted, escapes counted; declared, it compiles", () => {
    // 8 names, unique to this test (every function is new to the shared cache), whose JSON is exactly `length` long
    const names = (tag: string, length: number): string[] => {
      const list = Array.from({ length: 8 }, (_, i) => `${tag}${i}_`)
      list[7] = list[7]!.padEnd(list[7]!.length + length - JSON.stringify(list).length, "x")
      expect(JSON.stringify(list).length).toBe(length)
      return list
    }
    const long = names("longNames", MAX_COMPILED_PEER_JSON + 1)
    const short = names("shortNames", MAX_COMPILED_PEER_JSON)
    // few UTF-16 units, but JSON writes a control character as 6 (\u0001): what the code and its cache key hold
    const escaped = Array.from({ length: 8 }, (_, i) => `escapedNames${i}_` + "\u0001".repeat(MAX_COMPILED_PEER_JSON / 8 / 6 + 1))
    expect(escaped.join("").length).toBeLessThan(MAX_COMPILED_PEER_JSON / 2)
    expect(JSON.stringify(escaped).length).toBeGreaterThan(MAX_COMPILED_PEER_JSON)
    const types = { Long: long, Short: short, Escaped: escaped }
    const values = (props: string[]): Array<Record<string, number>> =>
      Array.from({ length: COMPILE_AFTER + 1 }, () => Object.fromEntries(props.map((p, i) => [p, i])))
    const state = [...values(long), ...values(short), ...values(escaped)]
    const enc = new PatchEncoder({ types, codegen: false })
    const peer = new PatchDecoder({ codegen: true })
    expect(peer.decodeState(enc.reset(state))).toStrictEqual(state)
    const [L, S, E] = internals(peer).types
    expect(L.interpreted).toBe(true)
    expect(L.decode).toBe(null)
    expect(E.interpreted).toBe(true)
    expect(E.decode).toBe(null)
    // exactly the cap: compiled
    expect(S.decode).not.toBe(null)
    // the same types declared by the decoder itself: a long name costs only what the codec declares
    const own = new PatchDecoder({ codegen: true, types })
    expect(own.decodeState(enc.snapshot(state, { types: false }))).toStrictEqual(state)
    expect(internals(own).types[0].decode).not.toBe(null)
  })
})

describe("generated and interpreted code give the same bytes", () => {
  class Empty {}
  const types = { P: ["x", "y", "d"], Q: ["a", "b"], Empty }
  const many = (n: number, make: (i: number) => unknown) => Array.from({ length: n }, (_, i) => make(i))
  const state = () => ({
    p: many(COMPILE_AFTER * 3, (i) => ({ x: i % 3 ? i : undefined, y: i % 4 ? { k: i } : undefined, d: i % 5 ? new Date(i) : "s" })),
    q: many(COMPILE_AFTER * 3, (i) => ({ a: i % 2 ? () => 1 : "a", b: { toJSON: () => (i % 3 ? undefined : [i]) } })),
    e: many(COMPILE_AFTER * 2, () => new Empty()),
  })

  test("reset, snapshot, patches and late joins", () => {
    const run = (codegen: boolean) => {
      const enc = new PatchEncoder({ types, codegen })
      const dec = new PatchDecoder({ codegen })
      const out: string[] = []
      const s = state()
      out.push(hex(enc.reset(s)), JSON.stringify(dec.decodeState(s && enc.reset(s))))
      out.push(hex(enc.snapshot(state())))
      for (let i = 0; i < COMPILE_AFTER * 2; i++) {
        out.push(hex(enc.encode({ op: "add", path: "/p/-", value: { x: undefined, y: { k: i } } })))
        out.push(JSON.stringify(dec.decode(enc.encode({ op: "replace", path: "/p/0", value: { x: i, y: undefined } }))))
      }
      const late = new PatchDecoder({ codegen })
      const snap = enc.snapshot(Object.assign(state(), { p: [{ x: COMPILE_AFTER * 2 - 1 }, ...state().p.slice(1), ...many(COMPILE_AFTER * 2, (i) => ({ y: { k: i } }))] }))
      out.push(hex(snap), JSON.stringify(late.decodeState(snap)))
      errorOf(() => enc.snapshot(Object.assign(state(), { p: [{ x: 1, y: 2 }] })), "OUT_OF_SYNC")
      return out
    }
    expect(run(true)).toStrictEqual(run(false))
  })

  test("null and bigint in typed props, created and verified by generated code", () => {
    for (const codegen of [true, false]) {
      const enc = new PatchEncoder({ types: { P: ["x", "y"] }, codegen })
      const list = many(COMPILE_AFTER * 2, (i) => ({ x: null, y: i }))
      expect(new PatchDecoder({ codegen }).decodeState(enc.reset({ list }))).toStrictEqual({ list })
      expect(new PatchDecoder({ codegen }).decodeState(enc.snapshot({ list }))).toStrictEqual({ list })
      errorOf(() => enc.snapshot({ list: list.map((v, i) => i ? v : { x: null, y: 1n }) }), "UNSUPPORTED")
      errorOf(() => enc.encode({ op: "add", path: "/list/-", value: { x: null, y: 1n } }), "UNSUPPORTED")
    }
  })
})

describe("generated code for wide types", () => {
  // a type with a "child" prop, nested `depth` levels; 9 siblings first, so that the type is compiled
  const nested = (props: number, depth: number) => {
    const names = ["child", ...Array.from({ length: props - 1 }, (_, i) => "p" + i)]
    const make = (d: number): object => ({ child: d > 1 ? make(d - 1) : null })
    return { types: { T: names }, state: { warm: Array.from({ length: 9 }, () => make(1)), deep: make(depth) } }
  }

  test.each([MAX_COMPILED_PROPS, MAX_COMPILED_PROPS + 1, 200])("%d props nested 498 levels: generated and interpreted decode agree", (props) => {
    const { types, state } = nested(props, MAX_DEPTH - 2)
    const snapshot = new PatchEncoder({ types }).reset(state)
    const generated = new PatchDecoder({ codegen: true })
    expect(generated.decodeState(snapshot)).toStrictEqual(new PatchDecoder({ codegen: false }).decodeState(snapshot))
    // wider types stay interpreted: one local per prop and level would not fit the stack
    expect(internals(generated).types[0].decode !== null).toBe(props <= MAX_COMPILED_PROPS)
  })

  test("a type of 20 000 props: reset, decode and late joins, generated or not", () => {
    const props = Array.from({ length: 20000 }, (_, i) => "p" + i)
    const state = { l: Array.from({ length: COMPILE_AFTER + 2 }, (_, k) => Object.fromEntries(props.map((p, i) => [p, (i + k) & 1]))) }
    for (const codegen of [true, false]) {
      const enc = new PatchEncoder({ types: { W: props }, codegen })
      const dec = new PatchDecoder({ codegen })
      expect(dec.decodeState(enc.reset(state))).toStrictEqual(state)
      expect(new PatchDecoder({ codegen }).decodeState(enc.snapshot(state))).toStrictEqual(state)
      expect(new PatchDecoder({ codegen }).decodeState(enc.snapshot(state))).toStrictEqual(state)
    }
  }) // heavy: about 1 s alone, longer under many concurrent suites
})

describe("code generation blocked after a codec was created", () => {
  test("codegen: true where new Function is blocked is an invalid option", () => {
    try {
      setFunctionFactory(() => { throw new EvalError("blocked") })
      expect(errorOf(() => new PatchEncoder({ codegen: true }), "INVALID_OPTION").message).toContain("code generation is blocked")
      errorOf(() => new PatchDecoder({ codegen: true }), "INVALID_OPTION")
    } finally {
      setFunctionFactory(undefined)
    }
  })

  test("a failed generation falls back to the interpreted code, with the same bytes", () => {
    const types = { G: ["g1", "g2"] }
    const state = { l: Array.from({ length: COMPILE_AFTER * 2 }, (_, i) => ({ g1: i, g2: { k: i } })) }
    const enc = new PatchEncoder({ types, codegen: true })
    const dec = new PatchDecoder({ codegen: true })
    let snapshot: Uint8Array
    let late: Uint8Array
    try {
      // the probe (`return 1`) still works: only the generated functions fail
      setFunctionFactory((...args: string[]) => {
        if (args[0] === "return 1") { return () => 1 }
        throw new EvalError("blocked")
      })
      snapshot = enc.reset(state)
      late = enc.snapshot(state)
      expect(dec.decodeState(snapshot)).toStrictEqual(state)
      expect(new PatchDecoder({ codegen: true }).decodeState(late)).toStrictEqual(state)
    } finally {
      setFunctionFactory(undefined)
    }
    const type = internals(enc).types[0]
    expect([type.interpreted, type.create, type.verify, internals(dec).types[0].decode]).toStrictEqual([true, null, null, null])
    const plain = new PatchEncoder({ types, codegen: false })
    expect(hex(snapshot)).toBe(hex(plain.reset(state)))
    expect(hex(late)).toBe(hex(plain.snapshot(state)))
  })
})

describe("a typed prop named __proto__ stays interpreted with codegen", () => {
  test("used more often than COMPILE_AFTER", () => {
    const types = { P: ["__proto__", "x"] }
    const item = () => { const o: Record<string, unknown> = { x: 1 }; Object.defineProperty(o, "__proto__", { value: { y: 2 }, enumerable: true, writable: true, configurable: true }); return o }
    const state = { l: Array.from({ length: COMPILE_AFTER * 2 }, item) }
    const enc = new PatchEncoder({ types, codegen: true })
    const dec = new PatchDecoder({ codegen: true })
    const decoded = dec.decodeState<any>(enc.reset(state))
    expect(new PatchDecoder({ codegen: true }).decodeState<any>(enc.snapshot(state)).l[COMPILE_AFTER + 1]).toStrictEqual(decoded.l[COMPILE_AFTER + 1])
    expect(Object.getPrototypeOf(decoded.l[COMPILE_AFTER + 1])).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(decoded.l[COMPILE_AFTER + 1], "__proto__")?.value).toStrictEqual({ y: 2 })
    const type = internals(enc).types[0]
    expect([type.create, type.verify, internals(dec).types[0].decode]).toStrictEqual([null, null, null])
  })
})
