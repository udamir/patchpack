// Hostile input: valid snapshots, patch messages and values with random byte edits. Every failure must be a
// PatchpackError (never a TypeError or RangeError), every decode must finish quickly, and the memory a decoder
// reserves must stay bounded by the message size.
//
// FUZZ_RUNS=200000 pnpm exec vp test run tests/fuzz.test.ts --testTimeout=0   longer run;  SEED=123 ...   replay a failure (see helpers.ts)

import { describe, test, expect, beforeEach } from "vite-plus/test"
import fc from "fast-check"

import { PatchEncoder, PatchDecoder, PatchpackError, decodeValue, type JsonPatch } from "../src/index"
import { freeIdAllowance } from "../src/codec/tags"
import { setEpochSource } from "../src/encoder"
import { bytes, varint, nodesOf, keysOf, applyPatch, fcParams, seededEpochs, expectQuick } from "./helpers"

const RUNS = Number(process.env["FUZZ_RUNS"] ?? 50000)
const params = (numRuns: number): fc.Parameters<unknown> => fcParams(numRuns)
// encoder epochs from the seed: the samples below, and each test
setEpochSource(seededEpochs())
beforeEach(() => { setEpochSource(seededEpochs()) })
const TYPES = { P: ["x", "y"], U: ["name", "tags", "info"] }
const STRINGS = ["on"]

interface Sample { snapshot: Uint8Array, late: Uint8Array, patches: Uint8Array[], withTypes: boolean }

const states: Array<[unknown, JsonPatch[]]> = [
  [
    { a: 1, b: "str", l: [1, 2, { x: 1, y: [3] }], m: { k1: { name: "n", tags: ["a"] }, k2: null }, d: new Date(5), bin: new Uint8Array([1, 2]) },
    [
      { op: "add", path: "/m/k3", value: { name: "on", info: { k1: 1 } } },
      { op: "add", path: "/l/1", value: [1, { x: 2 }] },
      { op: "remove", path: "/m/k1", oldValue: { name: "n", tags: ["a"] } },
    ],
  ],
  [
    [{ x: 1, y: 2 }, "x".repeat(40), -5, 1.5, 2 ** 40, { deep: { deeper: [[], {}] } }],
    [
      { op: "add", path: "/0/x", value: { name: "q", tags: [] } },
      { op: "remove", path: "/1", oldValue: "x".repeat(40) },
    ],
  ],
  [
    { many: Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["key" + i, i % 3 ? i : { v: i }])) },
    [
      { op: "remove", path: "/many/key1" },
      { op: "add", path: "/many/z", value: { key2: 1, key3: [1] } },
      { op: "replace", path: "/many/key3", value: { v: 1 }, oldValue: 3 },
    ],
  ],
]

const samples: Sample[] = []
for (const [initial, ops] of states) {
  for (const withTypes of [true, false]) {
    const enc = new PatchEncoder({ types: TYPES, strings: STRINGS, maxKeys: 7 })
    const state = structuredClone(initial)
    const snapshot = enc.reset(state, { types: withTypes })
    const patches = ops.map((p) => {
      const msg = enc.encode(p).slice()
      applyPatch(state, p)
      return msg
    })
    samples.push({ snapshot, late: enc.snapshot(state, { types: withTypes }), patches, withTypes })
  }
}

const edit = fc.record({ kind: fc.nat(4), at: fc.nat(), byte: fc.nat(255), bit: fc.nat(7) })
type Edit = typeof edit extends fc.Arbitrary<infer T> ? T : never

const mutate = (b: Uint8Array, edits: readonly Edit[]): Uint8Array => {
  const out = Array.from(b)
  for (const e of edits) {
    const at = e.at % (out.length + 1)
    const some = e.at % Math.max(out.length, 1)
    if (e.kind === 0 && out.length) {
      out[some] = e.byte
    } else if (e.kind === 1 && out.length) {
      out.splice(some, 1)
    } else if (e.kind === 2) {
      out.splice(at, 0, e.byte)
    } else if (e.kind === 3) {
      out.splice(at, 0, 0xff, 0xff, 0xff, 0xff, 0x0f) // a large varint
    } else if (out.length) {
      out[some] ^= 1 << e.bit
    }
  }
  return new Uint8Array(out)
}

/** what a decoder holds after a message of `length` bytes: bounded by the message size */
const expectBounded = (dec: PatchDecoder, length: number): void => {
  const bound = 2 * (freeIdAllowance(length) + length) + 64
  expect(nodesOf(dec).kind.length).toBeLessThanOrEqual(bound)
  expect(nodesOf(dec).nextId).toBeLessThanOrEqual(bound)
  expect(keysOf(dec).refs.length).toBeLessThanOrEqual(bound)
  expect(dec.stats.nodes).toBeLessThanOrEqual(length + 1)
}

/** a decode that may fail with a PatchpackError only */
const tolerate = (what: () => unknown): void => {
  try {
    what()
  } catch (e) {
    if (!(e instanceof PatchpackError)) { throw e }
  }
}

/** one fuzz case from scratch (a fresh decoder); returns the decoder and the size its memory is bounded by */
const scenario = (si: number, which: number, edits: readonly Edit[], pick: number): [PatchDecoder, number] => {
  const s = samples[si]
  const dec = new PatchDecoder(s.withTypes ? {} : { types: TYPES, strings: STRINGS })
  if (which === 0 || which === 1) {
    const input = mutate(which === 0 ? s.snapshot : s.late, edits)
    tolerate(() => dec.decodeState(input))
    return [dec, input.length]
  }
  if (which === 2) {
    // a valid session, then one edited patch message
    dec.decodeState(s.snapshot)
    const last = pick % s.patches.length
    for (let j = 0; j < last; j++) { dec.decode(s.patches[j]) }
    const input = mutate(s.patches[last], edits)
    tolerate(() => dec.decode(input))
    return [dec, s.snapshot.length]
  }
  tolerate(() => decodeValue(mutate(s.patches[pick % s.patches.length], edits), { types: TYPES }))
  return [dec, 0]
}

describe("random byte edits of valid messages", () => {
  test("decoders fail only with PatchpackError, quickly, with bounded memory", () => {
    const rss = process.memoryUsage().rss
    fc.assert(fc.property(
      fc.nat(samples.length - 1),
      fc.nat(3),
      fc.array(edit, { minLength: 1, maxLength: 3 }),
      fc.nat(),
      (si, which, edits, pick) => {
        // timed with its setup
        let result: [PatchDecoder, number] | undefined
        expectQuick(() => { result = scenario(si, which, edits, pick) })
        if (result![1] > 0) { expectBounded(result![0], result![1]) }
      },
    ), params(RUNS))
    expect(process.memoryUsage().rss - rss).toBeLessThan(256 * 2 ** 20)
  })
})

describe("hostile snapshots are rejected quickly", () => {
  const hostile = (hexBytes: string) => {
    const input = bytes(hexBytes)
    const rss = process.memoryUsage().rss
    let dec = new PatchDecoder()
    expectQuick(() => {
      dec = new PatchDecoder()
      expect(() => dec.decodeState(input)).toThrow(expect.objectContaining({ code: "MALFORMED" }))
    })
    expect(process.memoryUsage().rss - rss).toBeLessThan(64 * 2 ** 20)
    expectBounded(dec, input.length)
  }

  /** free ids a small snapshot may imply */
  const FLOOR = freeIdAllowance(0)

  test.each([FLOOR + 2, 1e6, 3e7, 2 ** 31, 2 ** 53 - 1])("trailer nextId %d", (nextId) => {
    // f0, flags 8, body length 1: an empty map; trailer: nextId, R = 1, (0, 1)
    hostile(`f0 08 01 d0 ${varint(nextId)} 01 00 01`)
  })

  test("the largest nextId the allowance accepts", () => {
    // 1 live node, FLOOR free ids
    const dec = new PatchDecoder()
    expect(dec.decodeState(bytes(`f0 08 01 d0 ${varint(FLOOR + 1)} 01 00 01`))).toStrictEqual({})
    expect(dec.stats.freeIds).toBe(FLOOR)
  })

  test.each([1e6, 3e7 - 1, 3e7, 2 ** 31])("key-table id %d", (id) => {
    // f0, flags 4; key table: K = 1, R = 1, (gap id, 1), "a"; body: map of 1, entry id (token 2 id + 1), 0
    const entry = `01 01 ${varint(id)} 01 8161 d1 ${varint(2 * id + 1)} 00`
    hostile(`f0 04 ${entry}`)
    // with flag 32 and the largest maxKeys: rejected by the free-id allowance
    hostile(`f0 24 ${varint(2 ** 32 - 1)} ${entry}`)
  })

  test("maxKeys of 2^32 or more", () => {
    hostile(`f0 20 ${varint(2 ** 32)} d0`)
  })

  test("huge counts in a small message", () => {
    hostile(`f0 00 ca ${varint(2 ** 31)}`) // array length
    hostile(`f0 00 cb ${varint(2 ** 31)}`) // map slots
    hostile(`f0 01 ${varint(2 ** 31)}`) // type count
    hostile(`f0 02 ${varint(2 ** 31)}`) // declared string count
    hostile(`f0 04 ${varint(2 ** 12)} 01 00 ${varint(2 ** 12)}`) // key count
    hostile(`f0 00 c4 ${varint(2 ** 31)} 61`) // string length
    hostile(`f0 00 cd ${varint(2 ** 31)} 61`) // binary length
    hostile(`f0 08 01 d0 01 ${varint(2 ** 31)} 00 01`) // id runs
  })
})

describe("a decoder after a failed message behaves as a fresh one", () => {
  const LEFT_TYPES = { P: ["x", "y"], U: ["name", "tags", "info"] }
  const options = (typed: boolean) => typed ? { types: LEFT_TYPES, strings: ["on"] } : {}

  // sessions with explicit ids (a late join after removes) or trivial ids (reset), with and without an epoch
  interface Session { snapshot: Uint8Array, patches: Uint8Array[] }
  const sessions: Session[] = []
  for (const sessionCheck of [false, true]) {
    for (const late of [false, true]) {
      const enc = new PatchEncoder({ types: LEFT_TYPES, strings: ["on"], maxKeys: 9, sessionCheck })
      enc.reset({ a: [{ x: 1, y: [1, { q: 2 }] }, { name: "n", tags: ["t"] }, [1, [2, [3]]]], m: { k1: { z: {} }, k2: [{}], k3: "on" }, b: {} })
      enc.encode([{ op: "remove", path: "/a/0" }, { op: "remove", path: "/m/k1" }, { op: "add", path: "/m/k4", value: { w: [{}] } }])
      const state = { a: [{ name: "n", tags: ["t"] }, [1, [2, [3]]]], m: { k2: [{}], k3: "on", k4: { w: [{}] } }, b: {} }
      const snapshot = late ? enc.snapshot(state) : enc.reset(state)
      const patches = ([
        [{ op: "add", path: "/b/n", value: { x: 1, y: { r: [] } } }],
        [{ op: "replace", path: "/m/k2/0", value: { deep: { deeper: [1] } }, oldValue: {} }],
        [{ op: "remove", path: "/a/1/1" }, { op: "add", path: "/a/0/info", value: [{}] }],
        [{ op: "replace", path: "/m/k4/w/0", value: 5 }, { op: "add", path: "/z", value: [[], {}] }],
      ] as JsonPatch[][]).map((p) => enc.encode(p).slice())
      sessions.push({ snapshot, patches })
    }
  }

  /** the whole schema of a decoder: node columns, map slots, key table and free ids */
  const view = (dec: PatchDecoder): string => {
    const t = nodesOf(dec)
    const k = keysOf(dec)
    const out: unknown[] = [t.nextId, t.live, t.root, Array.from(t.heap.a.subarray(0, t.heap.n)).sort((a, b) => a - b)]
    for (let id = 0; id < t.nextId; id++) {
      const m = t.maps[id]
      out.push(t.kind[id] === 0 ? "_" : [t.kind[id], t.type[id], t.parent[id], t.pos[id], t.size[id], t.depth[id], t.kids[id], m && [m.keys, m.keyIds, m.holes]])
    }
    const live: string[] = []
    for (let i = 0; i < k.nextId; i++) { if (k.refs[i] >= 0) { live.push(`${i}=${k.str[i]}#${k.refs[i]}`) } }
    out.push(k.count, k.max, k.nextId, live, Array.from(k.heap.a.subarray(0, k.heap.n)).sort((a, b) => a - b))
    return JSON.stringify(out)
  }

  /** a valid session on a decoder: its decoded output and its schema afterwards */
  const runSession = (dec: PatchDecoder, s: Session): string => {
    try {
      const out = [JSON.stringify(dec.decodeState(s.snapshot))]
      for (const p of s.patches) { out.push(JSON.stringify(dec.decode(p))) }
      return out.join("\n") + "\n" + view(dec)
    } catch (e) {
      return `THROW ${(e as PatchpackError).code} ${(e as Error).message}`
    }
  }

  test("random failed messages, then a valid session: the same output and schema as a fresh decoder", () => {
    fc.assert(fc.property(
      fc.boolean(),
      fc.array(fc.record({ session: fc.nat(sessions.length - 1), which: fc.nat(3), pick: fc.nat(3), edits: fc.array(edit, { minLength: 1, maxLength: 3 }) }), { minLength: 1, maxLength: 3 }),
      fc.nat(sessions.length - 1),
      (typed, failures, next) => {
        const dec = new PatchDecoder(options(typed))
        for (const f of failures) {
          const s = sessions[f.session]
          if (f.which === 0) {
            tolerate(() => dec.decodeState(mutate(s.snapshot, f.edits)))
          } else if (f.which === 1) {
            dec.decodeState(s.snapshot)
            tolerate(() => dec.decode(mutate(s.patches[f.pick], f.edits)))
          } else if (f.which === 2) {
            dec.decodeState(s.snapshot)
            dec.decode(s.patches[0])
            tolerate(() => dec.decode(mutate(s.patches[1 + f.pick % 3], f.edits)))
          } else {
            tolerate(() => dec.decodeValue(mutate(s.patches[f.pick], f.edits)))
          }
        }
        expect(runSession(dec, sessions[next])).toBe(runSession(new PatchDecoder(options(typed)), sessions[next]))
      },
    ), params(Math.ceil(RUNS / 10)))
  })
})
