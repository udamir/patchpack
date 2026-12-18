// Differential properties: an encoder and its decoders (the first client, clients that join later with or without
// the types in the snapshot, clients after a reset) stay in sync through random patch batches: decoded patches,
// client states and the whole schema (compareSchema) are compared after every batch. A twin encoder with the
// opposite codegen setting gets the same calls and must give identical bytes, errors and schema.
//
// PROP_RUNS=20000 pnpm exec vp test run tests/patchpack.property.test.ts --testTimeout=0   longer run
// SEED=123 ...                                                        replay a failure (the seed is in the error; see helpers.ts)
// Values are compared as canon(...) with toStrictEqual: an own "constructor" key defeats toStrictEqual's type check.

import { describe, test, expect, beforeEach } from "vite-plus/test"
import fc from "fast-check"

import { applyDecodedPatches, PatchEncoder, PatchDecoder, PatchpackError, type JsonPatch, type SnapshotOptions } from "../src/index"
import { setEpochSource } from "../src/encoder"
import { clone, norm, canon, pointer, segments, getAt, applyPatch, isContainer, compareSchema, expectSameStats, fcParams, seededEpochs } from "./helpers"

const RUNS = Number(process.env["PROP_RUNS"] ?? 2000)
const params = (numRuns: number): fc.Parameters<unknown> => fcParams(numRuns)
// encoder epochs from the seed: a replay creates the same epochs
beforeEach(() => { setEpochSource(seededEpochs()) })

// 19 types (more than 16: type indexes 16+ use the long form); Big has 20 props
const TYPES: Record<string, string[]> = {
  Point: ["x", "y"],
  User: ["name", "tags", "info"],
  Esc: ["a/b", "c~d"],
  Big: Array.from({ length: 20 }, (_, i) => "p" + i),
  ...Object.fromEntries(Array.from({ length: 15 }, (_, i) => ["F" + i, ["f" + i, "v"]])),
}
const STRINGS = ["on", "off", "idle", "é".repeat(20)]

const MANY = Array.from({ length: 30 }, (_, i) => "k" + i)
const KEYS = [
  "x", "y", "name", "tags", "info", "a", "b", "", "a/b", "c~d", "~1", "~0", "-", "0", "15", "__proto__", "constructor",
  "toJSON", "é", "😀", "日本", "k".repeat(64), "k".repeat(65), "é".repeat(64), "😀".repeat(32), "😀".repeat(32) + "a",
  "p3", "f2", "v", ...MANY,
]

// ------------------------------------------------------------------ values

const nastyNumber = fc.constantFrom(0, -0, 1, -1, 31, 32, -32, -33, 127, 128, 255, 256, 16383, 16384, 2 ** 31 - 1, 2 ** 31,
  -(2 ** 31), -(2 ** 31) - 1, 2 ** 32, 2 ** 53 - 1, 2 ** 53, -(2 ** 53), NaN, Infinity, -Infinity, 0.5, 0.1, 1e-45,
  Number.MIN_VALUE, Number.MAX_VALUE, -1.25)
const string = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 40 }),
  fc.string({ unit: "binary", maxLength: 40 }),
  fc.constantFrom(...STRINGS, "of", "", "x".repeat(31), "x".repeat(32), "é".repeat(16), "é".repeat(17), "😀".repeat(16), "﻿bom", "a".repeat(1000)),
)
const leaf = fc.oneof(
  { weight: 3, arbitrary: fc.integer() },
  { weight: 2, arbitrary: nastyNumber },
  fc.double(),
  { weight: 3, arbitrary: string },
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  fc.integer({ min: -1e12, max: 1e12 }).map((t) => new Date(t)),
  fc.constant(new Date(NaN)),
  fc.uint8Array({ maxLength: 8 }),
)

const value: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  value: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    { weight: 4, arbitrary: leaf },
    fc.array(tie("value"), { maxLength: 4 }),
    fc.array(leaf, { minLength: 14, maxLength: 22 }),
    fc.dictionary(fc.constantFrom(...KEYS), tie("value"), { maxKeys: 4 }),
    fc.dictionary(fc.constantFrom(...MANY), leaf, { minKeys: 14, maxKeys: 22 }),
    fc.record({ x: tie("value"), y: tie("value") }, { requiredKeys: [] }),
    fc.record({ name: string, tags: fc.array(string, { maxLength: 3 }), info: tie("value") }, { requiredKeys: ["name"] }),
    fc.record({ p0: tie("value"), p7: leaf, p16: leaf, p19: tie("value") }, { requiredKeys: ["p16"] }),
    fc.integer({ min: 0, max: 14 }).chain((i) => fc.record({ ["f" + i]: tie("value"), v: leaf }, { requiredKeys: ["f" + i] })),
  ),
})).value

const longRoot = fc.oneof(
  // a long array (escaped indexes, middle inserts and removes)
  fc.record({ l: fc.array(fc.oneof(leaf, fc.array(leaf, { maxLength: 3 }), fc.record({ x: leaf })), { minLength: 14, maxLength: 30 }) }),
  // a large map (compaction after many removes)
  fc.record({ m: fc.dictionary(fc.constantFrom(...MANY), fc.oneof(leaf, fc.dictionary(fc.constantFrom("a", "b", "x", "k1"), leaf, { maxKeys: 3 })), { minKeys: 20, maxKeys: 30 }) }),
)
const root = fc.oneof(fc.dictionary(fc.constantFrom(...KEYS), value, { maxKeys: 8 }), longRoot)

// ------------------------------------------------------------------ reference model: types of the object nodes

/** the encoder's rule for plain objects: the first declared type that has all keys; an empty object is a map */
const typeOf = (v: object): string | undefined => {
  const keys = Object.keys(v)
  if (!keys.length) { return undefined }
  return Object.keys(TYPES).find((t) => keys.every((k) => TYPES[t].includes(k)))
}

class TypeTracker {
  private readonly types = new WeakMap<object, string | undefined>()
  public track (v: unknown): void {
    if (!isContainer(v)) { return }
    if (!Array.isArray(v)) { this.types.set(v, typeOf(v)) }
    for (const k of Object.keys(v)) { this.track((v as Record<string, unknown>)[k]) }
  }
  public get (v: object): string | undefined { return this.types.get(v) }
}

const containers = (v: unknown, path: string[] = [], out: string[][] = []): string[][] => {
  if (isContainer(v)) {
    out.push(path)
    for (const k of Object.keys(v)) { containers((v as Record<string, unknown>)[k], [...path, k], out) }
  }
  return out
}

// ------------------------------------------------------------------ patches

const makeStep = (focused: boolean) => fc.record({
  // focused: mostly the long array or map under the root (node 1), mostly removes, small values
  target: focused ? fc.oneof({ weight: 8, arbitrary: fc.constant(1) }, fc.nat()) : fc.oneof(fc.constant(0), fc.constant(1), fc.nat()),
  kind: focused ? fc.oneof({ weight: 4, arbitrary: fc.constant(2) }, fc.nat(2)) : fc.oneof(fc.nat(2), fc.constant(2), fc.constant(0)),
  key: fc.oneof(fc.constantFrom(...KEYS), fc.constantFrom(...MANY)),
  pos: fc.nat(),
  append: fc.boolean(),
  value: focused ? fc.oneof({ weight: 4, arbitrary: leaf }, value) : value,
  withOld: fc.boolean(),
  join: fc.nat(6),
  typedClient: fc.boolean(),
  batch: fc.nat(3),
  invalid: fc.nat(30),
  reset: fc.nat(30),
})
const step = makeStep(false)
const focusedStep = makeStep(true)
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never

/** a valid RFC 6902 patch for the reference state */
const buildPatch = (state: unknown, types: TypeTracker, s: Step): JsonPatch => {
  const list = containers(state)
  const path = list[s.target % list.length]
  const container = getAt(state, path)
  let op = (["add", "replace", "remove"] as const)[s.kind]
  let key: string
  if (Array.isArray(container)) {
    if (!container.length) { op = "add" }
    key = op === "add" && s.append ? "-" : String(s.pos % (container.length + (op === "add" ? 1 : 0)))
  } else {
    const type = types.get(container)
    // a typed prop or map value that is undefined is absent: replace and remove need a present one
    const existing = Object.keys(container).filter((k) => container[k] !== undefined)
    if (!existing.length) { op = "add" }
    if (op !== "add") {
      key = existing[s.pos % existing.length]
    } else if (type !== undefined) {
      key = TYPES[type][s.pos % TYPES[type].length]
    } else {
      key = s.key
    }
  }
  const p = pointer([...path, key])
  if (op === "remove") {
    return s.withOld ? { op, path: p, oldValue: clone(container[key]) } : { op, path: p }
  }
  if (op === "replace") {
    return s.withOld ? { op, path: p, value: clone(s.value), oldValue: clone(container[key]) } : { op, path: p, value: clone(s.value) }
  }
  return { op, path: p, value: clone(s.value) }
}

/** what a decoder returns for a patch: "-" becomes the index, values normalized, an undefined oldValue is left out */
const expected = (patch: JsonPatch, before: unknown): JsonPatch => {
  let path = patch.path
  if (path.endsWith("/-")) {
    const parent = getAt(before, segments(path).slice(0, -1))
    if (Array.isArray(parent)) { path = path.slice(0, -1) + parent.length }
  }
  if (patch.op === "remove") {
    return patch.oldValue === undefined ? { op: "remove", path } : { op: "remove", path, oldValue: norm(patch.oldValue) }
  }
  if (patch.op === "replace" && patch.oldValue !== undefined) {
    return { op: "replace", path, value: norm(patch.value), oldValue: norm(patch.oldValue) }
  }
  return { op: patch.op, path, value: norm(patch.value) }
}

/** invalid ops: [patch, fails while resolving its path (before any schema change)] */
const invalidOp = (s: Step, valid: JsonPatch): [unknown, boolean] => {
  switch (s.pos % 5) {
    case 0: return [{ op: "replace", path: "/nope~2/x", value: 1 }, true]
    case 1: return [{ op: "move", from: "/a", path: valid.path }, true]
    case 2: return [{ op: "replace", path: valid.path + "/99999/x", value: 1 }, true]
    // no leading "/" (slicing it off a valid path is not enough: "/" + a root key "" would leave "")
    case 3: return [{ op: "replace", path: "nope" + valid.path, value: 1 }, true]
    default: return [{ op: "add", path: valid.path, value: { a: [1n] } }, false] // bigint: fails while writing
  }
}

interface Client { dec: PatchDecoder, state: unknown }

/** the result of f on the encoder, which must equal f on the twin: the same bytes or the same error */
const twinned = <T>(enc: PatchEncoder, twin: PatchEncoder, f: (e: PatchEncoder) => T): T => {
  const outcome = (e: PatchEncoder): { value?: T, error?: unknown } => {
    try {
      return { value: f(e) }
    } catch (error) {
      return { error }
    }
  }
  const a = outcome(enc)
  const b = outcome(twin)
  if (a.error !== undefined || b.error !== undefined) {
    const describe = (x: unknown) => x instanceof PatchpackError ? `${x.code} ${x.message}` : String(x)
    expect(describe(b.error)).toBe(describe(a.error))
    throw a.error
  }
  expect(b.value).toStrictEqual(a.value)
  return a.value as T
}

const run = (codegen: boolean, maxKeys: number, sessionCheck: boolean, initial: unknown, steps: Step[]): void => {
  const real = new PatchEncoder({ types: TYPES, strings: STRINGS, codegen, maxKeys, sessionCheck })
  const twin = new PatchEncoder({ types: TYPES, strings: STRINGS, codegen: !codegen, maxKeys, sessionCheck })
  // the same session epochs (the first one is random)
  ;(twin as any).epoch = (real as any).epoch
  const enc = {
    real,
    reset: (s: unknown, o?: SnapshotOptions) => twinned(real, twin, (e) => e.reset(s, o)),
    snapshot: (s: unknown, o?: SnapshotOptions) => twinned(real, twin, (e) => e.snapshot(s, o)),
    encode: (p: JsonPatch | JsonPatch[]) => twinned(real, twin, (e) => e.encode(p)),
  }
  let state = clone(initial)
  let types = new TypeTracker()
  types.track(state)

  const join = (typed: boolean, viaReset: boolean): Client => {
    // a typed client declares the encoder's types and strings and gets a snapshot without them (fingerprint)
    const dec = new PatchDecoder(typed ? { types: TYPES, strings: STRINGS, codegen } : { codegen })
    if (viaReset) {
      types = new TypeTracker()
      types.track(state)
    }
    const snapshot = viaReset ? enc.reset(state, { types: !typed }) : enc.snapshot(state, { types: !typed })
    const decoded = dec.decodeState(snapshot)
    expect(canon(decoded)).toStrictEqual(canon(norm(state)))
    expectSameStats(dec, real)
    compareSchema(real, dec, viaReset ? "reset" : "late join")
    return { dec, state: decoded }
  }

  let clients = [join(false, true)]
  for (let i = 0; i < steps.length;) {
    const size = steps[i].batch + 1
    // ops are applied to the reference state as they are built (the type of a node is tracked from its creation);
    // a batch with an invalid op is rolled back to this copy before the encoder is reset
    const backup = steps.slice(i, i + size).some((s) => s.invalid === 0) ? clone(state) : state
    const batch: unknown[] = []
    const wanted: JsonPatch[] = []
    let invalidAt = -1
    let resolveFails = false
    for (const s of steps.slice(i, i + size)) {
      const patch = buildPatch(state, types, s)
      if (s.invalid === 0) {
        invalidAt = batch.length
        const [bad, early] = invalidOp(s, patch)
        resolveFails = early
        batch.push(bad)
        break
      }
      wanted.push(expected(patch, state))
      batch.push(patch)
      applyPatch(state, patch)
      if (patch.op !== "remove") { types.track(getAt(state, segments(wanted[wanted.length - 1].path))) }
    }
    i += size
    const last = steps[Math.min(i, steps.length) - 1]

    if (invalidAt >= 0) {
      let error: unknown
      try {
        enc.encode((batch.length === 1 ? batch[0] : batch) as JsonPatch[])
      } catch (e) {
        error = e
      }
      expect(error).toBeInstanceOf(PatchpackError)
      if (invalidAt === 0 && resolveFails) {
        // nothing changed: the encoder still matches every client
        for (const c of clients) { compareSchema(real, c.dec, "after a rejected first op") }
        expect(canon(new PatchDecoder({ codegen }).decodeState(enc.snapshot(state)))).toStrictEqual(canon(norm(state)))
      } else {
        // the schema changed half-way: the encoder refuses work until reset
        state = backup
        expect(() => enc.snapshot(state)).toThrow(expect.objectContaining({ code: "POISONED" }))
        expect(() => enc.encode({ op: "add", path: "/x", value: 1 })).toThrow(expect.objectContaining({ code: "POISONED" }))
        clients = [join(last.typedClient, true)]
      }
      continue
    }

    const encoded = enc.encode((batch.length === 1 ? batch[0] : batch) as JsonPatch[])
    compareSchema(real, twin as unknown as PatchDecoder, "twin")
    for (const c of clients) {
      const decoded = c.dec.decode(encoded)
      expect(canon(decoded)).toStrictEqual(canon(wanted))
      applyDecodedPatches(c.state, decoded)
      expect(canon(c.state)).toStrictEqual(canon(norm(state)))
      expectSameStats(c.dec, real)
      compareSchema(real, c.dec, "after a batch")
    }
    if (last.reset === 0) {
      clients = [join(last.typedClient, true)]
    } else if (last.join === 0 && clients.length < 5) {
      clients.push(join(last.typedClient, false))
    } else if (last.join === 1) {
      // the same state gives identical snapshots
      expect(enc.snapshot(state)).toStrictEqual(enc.snapshot(state))
    }
  }
  // a late joiner of each kind at the end
  for (const typed of [false, true]) { join(typed, false) }
}

describe.each([true, false])("properties, codegen: %s", (codegen) => {
  test("decodeState(snapshot(state)) equals the state; repeated snapshots are identical", () => {
    fc.assert(fc.property(value, fc.boolean(), (state, withTypes) => {
      const enc = new PatchEncoder({ types: TYPES, strings: STRINGS, codegen })
      const client = () => new PatchDecoder(withTypes ? { codegen } : { types: TYPES, strings: STRINGS, codegen })
      const first = client()
      expect(canon(first.decodeState(enc.reset(state, { types: withTypes })))).toStrictEqual(canon(norm(state)))
      compareSchema(enc, first, "reset")
      const second = enc.snapshot(state, { types: withTypes })
      const late = client()
      expect(canon(late.decodeState(second))).toStrictEqual(canon(norm(state)))
      compareSchema(enc, late, "snapshot")
      expect(enc.snapshot(state, { types: withTypes })).toStrictEqual(second)
    }), params(RUNS))
  })

  test("random patch batches keep every client in sync (schema included), also late joiners and resets", () => {
    fc.assert(fc.property(
      fc.constantFrom(0, 1, 3, 4096),
      fc.boolean(),
      root,
      fc.array(step, { minLength: 3, maxLength: 20 }),
      (maxKeys, sessionCheck, initial, steps) => run(codegen, maxKeys, sessionCheck, initial, steps),
    ), params(RUNS))
  })

  test("long arrays and maps: escaped indexes, middle inserts and removes, map compaction", () => {
    fc.assert(fc.property(
      fc.constantFrom(0, 1, 3, 4096),
      fc.boolean(),
      longRoot,
      fc.array(focusedStep, { minLength: 20, maxLength: 45 }),
      (maxKeys, sessionCheck, initial, steps) => run(codegen, maxKeys, sessionCheck, initial, steps),
    ), params(Math.ceil(RUNS / 4)))
  })
})
