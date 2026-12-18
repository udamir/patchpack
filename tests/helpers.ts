// Shared test helpers: hex bytes, a reference JSON Patch model and the whole-schema comparison of an encoder and
// a decoder (node table, map slots, key table, free ids).

import { expect } from "vite-plus/test"
import type fc from "fast-check"
import { PatchpackError, PatchDecoder, type PatchEncoder, type JsonPatch, type PatchpackErrorCode } from "../src/index"
import { FREE, MAP_NODE as MAP } from "../src/schema/nodes"
import { freeIdAllowance } from "../src/codec/tags"

/** bytes from hex; whitespace is ignored */
export const bytes = (h: string): Uint8Array => new Uint8Array(Buffer.from(h.replace(/\s/g, ""), "hex"))
/** hex of bytes, no separators */
export const hex = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("hex")

/** unsigned LEB128 varint as hex */
export const varint = (v: number): string => {
  const out: number[] = []
  while (v > 127) {
    out.push((v % 128) | 128)
    v = Math.floor(v / 128)
  }
  out.push(v)
  return Buffer.from(out).toString("hex")
}

/**
 * Seeds and run lengths (environment variables):
 * - SEED: the seed of every fast-check run and of the encoders' starting epochs in seeded tests; random when unset.
 *   A failure prints it ("seed: N"): `SEED=N pnpm exec vp test run <file> -t "<test>"` replays it exactly.
 * - FUZZ_RUNS (tests/fuzz.test.ts, default 50 000) and PROP_RUNS (tests/patchpack.property.test.ts, default 2 000):
 *   longer runs.
 */
export const SEED = process.env["SEED"] === undefined ? Math.floor(Math.random() * 2 ** 31) : Number(process.env["SEED"])

/** fast-check parameters with SEED */
export const fcParams = (numRuns: number): fc.Parameters<unknown> => ({ numRuns, seed: SEED })

/**
 * the encoders' starting epochs as a sequence from SEED (xorshift32), instead of random bytes: install it with
 * `setEpochSource` before each seeded test, so that a replay creates the same epochs
 */
export const seededEpochs = (): (() => number) => {
  let x = (SEED ^ 0x9e3779b9) | 1
  return () => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return x & 0xff
  }
}

/**
 * What a decode of a small message may cost: less than TIME_SLACK ms, or else less than TIME_FACTOR times a reference
 * timed right after it in the same iteration (a loaded machine slows both): the most expensive small valid snapshot,
 * which makes a fresh decoder reserve the largest free-id allowance (about 30 ms here). Best of 3: a GC pause does not
 * repeat 3 times. Far below what a quadratic step or a huge allocation would take.
 */
const TIME_FACTOR = 30
const TIME_SLACK = 10
const REFERENCE = bytes(`f0 08 01 d0 ${varint(freeIdAllowance(0) + 1)} 01 00 01`)
export const expectQuick = (run: () => void): void => {
  let quick = false
  for (let i = 0; i < 3 && !quick; i++) {
    const t0 = performance.now()
    run()
    const t1 = performance.now()
    if (t1 - t0 < TIME_SLACK) { return }
    new PatchDecoder().decodeState(REFERENCE)
    quick = t1 - t0 < TIME_FACTOR * (performance.now() - t1)
  }
  expect(quick).toBe(true)
}

/**
 * runs f with the global Uint8Array replaced by a subclass whose constructor throws a RangeError, as an engine does when
 * it cannot allocate, for the lengths that `fails` selects (the sources create their buffers through the global). A
 * buffer created during the swap and kept by a codec makes its views (`subarray`) with Uint8Array, not the subclass, so
 * nothing of the swap outlives it; f must be synchronous (the global is restored when it returns).
 */
export const withAllocFailure = <T>(fails: (length: number) => boolean, f: () => T): T => {
  const Real = globalThis.Uint8Array
  class Capped extends Real {
    static get [Symbol.species] (): Uint8ArrayConstructor { return Real }
    constructor (a?: any, b?: any, c?: any) {
      if (typeof a === "number" && fails(a)) { throw new RangeError("Array buffer allocation failed") }
      super(a, b, c)
    }
  }
  globalThis.Uint8Array = Capped as Uint8ArrayConstructor
  let result: T
  try {
    result = f()
  } finally {
    globalThis.Uint8Array = Real
  }
  if (typeof (result as { then?: unknown } | null)?.then === "function") {
    throw new Error("withAllocFailure: f returned a promise, but the global is restored when it returns")
  }
  return result
}

/** the error a function throws, checked to be a PatchpackError with the code */
export const errorOf = (f: () => unknown, code: PatchpackErrorCode): PatchpackError => {
  try {
    f()
  } catch (e) {
    expect(e).toBeInstanceOf(PatchpackError)
    expect((e as PatchpackError).code).toBe(code)
    return e as PatchpackError
  }
  throw new Error("expected an error")
}

// ------------------------------------------------------------------ reference model

const isLeafObject = (v: object): boolean => v instanceof Date || v instanceof Uint8Array

/** a container of the state (object or array, not a Date or binary leaf) */
export const isContainer = (v: unknown): v is Record<string, unknown> | unknown[] =>
  typeof v === "object" && v !== null && !isLeafObject(v)

export const setOwn = (o: object, k: string, v: unknown): void => {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
}

/** deep copy that keeps Date, Uint8Array, undefined and "__proto__" keys */
export const clone = <T>(v: T): T => {
  if (typeof v !== "object" || v === null) { return v }
  if (v instanceof Date) { return new Date(v.getTime()) as T }
  if (v instanceof Uint8Array) { return v.slice() as T }
  if (Array.isArray(v)) { return v.map(clone) as T }
  const o = {}
  for (const k of Object.keys(v)) { setOwn(o, k, clone((v as Record<string, unknown>)[k])) }
  return o as T
}

/** what a decoder returns for a value: -0 is 0, undefined object values are dropped (arrays keep them) */
export const norm = (v: unknown): unknown => {
  if (typeof v === "number") { return Object.is(v, -0) ? 0 : v }
  if (typeof v !== "object" || v === null || isLeafObject(v)) { return v }
  if (Array.isArray(v)) { return v.map(norm) }
  const o = {}
  for (const k of Object.keys(v)) {
    const x = (v as Record<string, unknown>)[k]
    if (x !== undefined) { setOwn(o, k, norm(x)) }
  }
  return o
}

export const escapeKey = (k: string): string => k.replace(/~/g, "~0").replace(/\//g, "~1")
export const unescapeKey = (s: string): string => s.replace(/~1/g, "/").replace(/~0/g, "~")
export const pointer = (path: readonly string[]): string => path.map((p) => "/" + escapeKey(p)).join("")
export const segments = (path: string): string[] => path.split("/").slice(1).map(unescapeKey)

export const getAt = (doc: unknown, path: readonly string[]): any =>
  path.reduce<any>((v, k) => v[Array.isArray(v) ? +k : k], doc)

/**
 * RFC 6902 add / replace / remove on a document, in place. fast-json-patch is not used here: it either throws on
 * a "__proto__" key or (with banPrototypeModifications off) assigns it, which sets the prototype.
 */
export const applyPatch = (doc: unknown, patch: JsonPatch, cloneValue = true): void => {
  const segs = segments(patch.path)
  const key = segs.pop()!
  const parent = getAt(doc, segs)
  const value = patch.op === "remove" ? undefined : cloneValue ? clone(patch.value) : patch.value
  if (Array.isArray(parent)) {
    const i = key === "-" ? parent.length : +key
    if (patch.op === "add") {
      parent.splice(i, 0, value)
    } else if (patch.op === "replace") {
      parent[i] = value
    } else {
      parent.splice(i, 1)
    }
  } else if (patch.op === "remove") {
    delete parent[key]
  } else {
    setOwn(parent, key, value)
  }
}

// ------------------------------------------------------------------ schema comparison

/** the node table and key table columns that tests read (TypeScript-private in the library) */
interface Heap { a: Int32Array, n: number }
interface Keys { str: string[], refs: Int32Array, count: number, max: number, nextId: number, heap: Heap }
interface MapInfo { keys: Array<string | undefined>, keyIds: number[], holes: number }
export interface Nodes {
  kind: Uint8Array
  type: Uint16Array
  parent: Int32Array
  pos: Int32Array
  size: Int32Array
  depth: Uint16Array
  kids: Array<number[] | null>
  maps: Array<MapInfo | null>
  heap: Heap
  nextId: number
  live: number
  root: number
  keys: Keys
  kid (id: number, pos: number): number
}

/** a codec's TypeScript-private members, for tests that read or set them */
export const internals = (codec: object): any => codec

export const nodesOf = (codec: PatchEncoder | PatchDecoder): Nodes => (codec as any).nodes as Nodes
export const keysOf = (codec: PatchEncoder | PatchDecoder): Keys => (codec as any).keys as Keys

/** the ids in a heap (below `below`), sorted */
const heapSet = (h: Heap, below = Infinity): string =>
  Array.from(h.a.subarray(0, h.n)).filter((id) => id < below).sort((a, b) => a - b).join(",")

/** a decoder's stats equal the encoder's; its free ids are the encoder's below its nextId (see compareSchema) */
export const expectSameStats = (dec: PatchDecoder, enc: PatchEncoder): void => {
  const below = nodesOf(dec).nextId
  const free = Array.from(nodesOf(enc).heap.a.subarray(0, nodesOf(enc).heap.n)).filter((id) => id < below).length
  if (JSON.stringify(dec.stats) !== JSON.stringify({ ...enc.stats, freeIds: free })) {
    throw new Error(`stats ${JSON.stringify(dec.stats)} vs encoder ${JSON.stringify(enc.stats)} (${free} free ids below ${below})`)
  }
}

/** live key-table entries as "id:key:refs" */
export const liveKeys = (k: Keys): string => {
  const out: string[] = []
  for (let i = 0; i < k.nextId; i++) {
    if (k.refs[i] > 0) { out.push(`${i}:${JSON.stringify(k.str[i])}:${k.refs[i]}`) }
  }
  return out.join(" ")
}

/** consistency of one side: free heaps equal the free ids, key refcounts equal the slots that use them, links */
const selfCheck = (t: Nodes, side: string, errs: string[]): void => {
  const free: number[] = []
  for (let i = 0; i < t.nextId; i++) {
    if (t.kind[i] === FREE) { free.push(i) }
  }
  if (free.join(",") !== heapSet(t.heap)) { errs.push(`${side}: node heap ${heapSet(t.heap)} vs free ids ${free.join(",")}`) }
  if (t.live !== t.nextId - free.length) { errs.push(`${side}: live ${t.live} vs ${t.nextId - free.length} allocated`) }
  const uses = new Map<number, number>()
  for (let id = 0; id < t.nextId; id++) {
    if (t.kind[id] === FREE) { continue }
    const p = t.parent[id]
    if (p >= 0 && t.kid(p, t.pos[id]) !== id) { errs.push(`${side}: link of node ${id} broken`) }
    if (p < 0 && t.root !== id) { errs.push(`${side}: node ${id} has no parent and is not the root`) }
    if (t.kind[id] === MAP) {
      for (const x of t.maps[id]!.keyIds) {
        if (x >= 0) { uses.set(x, (uses.get(x) ?? 0) + 1) }
      }
    }
  }
  const k = t.keys
  const freeKeys: number[] = []
  let count = 0
  for (let i = 0; i < k.nextId; i++) {
    if (k.refs[i] < 0) { freeKeys.push(i) } else { count++ }
    if (k.refs[i] >= 0 && uses.get(i) !== k.refs[i]) { errs.push(`${side}: key ${i} refs ${k.refs[i]}, used by ${uses.get(i) ?? 0} slots`) }
  }
  for (const id of uses.keys()) {
    if (id >= k.nextId || k.refs[id] < 0) { errs.push(`${side}: a slot uses the free key id ${id}`) }
  }
  if (count !== k.count) { errs.push(`${side}: key count ${k.count} vs ${count} live entries`) }
  if (freeKeys.join(",") !== heapSet(k.heap)) { errs.push(`${side}: key heap ${heapSet(k.heap)} vs free ids ${freeKeys.join(",")}`) }
}

/**
 * Throws unless the decoder's schema equals the encoder's: node columns (kind, type, parent, pos, depth, size), kids
 * (null = all -1), map keys / keyIds / holes, key table live entries and refcounts, free heaps, nextId, live.
 */
export const compareSchema = (enc: PatchEncoder, dec: PatchDecoder, label: string): void => {
  const a = nodesOf(enc)
  const b = nodesOf(dec)
  const errs: string[] = []
  if (a.root !== b.root) { errs.push(`root ${a.root} vs ${b.root}`) }
  // a late joiner's nextId is the snapshot's highest live id + 1: the encoder's ids from there on are free, and
  // both sides allocate the same lowest free id
  if (b.nextId > a.nextId) { errs.push(`nextId ${a.nextId} vs ${b.nextId}`) }
  for (let id = b.nextId; id < a.nextId; id++) {
    if (a.kind[id] !== FREE) { errs.push(`encoder node ${id} is live above the decoder's nextId ${b.nextId}`) }
  }
  if (a.live !== b.live) { errs.push(`live ${a.live} vs ${b.live}`) }
  if (heapSet(a.heap, b.nextId) !== heapSet(b.heap)) { errs.push(`node heap ${heapSet(a.heap, b.nextId)} vs ${heapSet(b.heap)}`) }
  for (let id = 0; id < b.nextId && errs.length < 8; id++) {
    if (a.kind[id] !== b.kind[id]) {
      errs.push(`kind[${id}] ${a.kind[id]} vs ${b.kind[id]}`)
      continue
    }
    if (a.kind[id] === FREE) { continue }
    for (const col of ["type", "parent", "pos", "depth"] as const) {
      if (a[col][id] !== b[col][id]) { errs.push(`${col}[${id}] ${a[col][id]} vs ${b[col][id]}`) }
    }
    if (a.kind[id] !== MAP && a.size[id] !== b.size[id]) { errs.push(`size[${id}] ${a.size[id]} vs ${b.size[id]}`) }
    const n = a.kind[id] === MAP ? a.maps[id]!.keys.length : a.size[id]
    const ka = a.kids[id] ?? new Array<number>(n).fill(-1)
    const kb = b.kids[id] ?? new Array<number>(n).fill(-1)
    if (ka.join(",") !== kb.join(",")) { errs.push(`kids[${id}] ${ka.join(",")} vs ${kb.join(",")}`) }
    if (ka.length !== n || kb.length !== n) { errs.push(`kids[${id}] length ${ka.length} / ${kb.length} vs ${n} positions`) }
    if (a.kind[id] === MAP) {
      const ma = a.maps[id]!
      const mb = b.maps[id]!
      if (JSON.stringify(ma.keys) !== JSON.stringify(mb.keys)) { errs.push(`map keys[${id}] ${JSON.stringify(ma.keys)} vs ${JSON.stringify(mb.keys)}`) }
      if (ma.keyIds.join(",") !== mb.keyIds.join(",")) { errs.push(`map keyIds[${id}] ${ma.keyIds.join(",")} vs ${mb.keyIds.join(",")}`) }
      if (ma.holes !== mb.holes) { errs.push(`holes[${id}] ${ma.holes} vs ${mb.holes}`) }
    }
  }
  const ka = a.keys
  const kb = b.keys
  if (ka.count !== kb.count) { errs.push(`keys.count ${ka.count} vs ${kb.count}`) }
  if (ka.max !== kb.max) { errs.push(`keys.max ${ka.max} vs ${kb.max}`) }
  if (liveKeys(ka) !== liveKeys(kb)) { errs.push(`key table\n    ${liveKeys(ka)}\n    ${liveKeys(kb)}`) }
  // key nextId may differ (a late joiner ends at the last live entry); equal live entries and each side's heap
  // holding exactly its free ids make both allocate the same lowest free id
  selfCheck(a, "encoder", errs)
  selfCheck(b, "decoder", errs)
  if (errs.length) { throw new Error(`schema drift (${label}):\n  ` + errs.join("\n  ")) }
}

const PROTO = Symbol("prototype")

/**
 * A comparable form for toStrictEqual: plain objects become Maps (with their prototype). toStrictEqual compares
 * `a.constructor === b.constructor`, which fails for equal objects that have an own "constructor" key.
 */
export const canon = (v: unknown): unknown => {
  if (typeof v !== "object" || v === null || isLeafObject(v)) { return v }
  if (Array.isArray(v)) { return v.map(canon) }
  const proto: unknown = Object.getPrototypeOf(v)
  const entries: Array<[string | symbol, unknown]> = [[PROTO, proto === Object.prototype ? "Object" : proto]]
  for (const k of Object.keys(v)) { entries.push([k, canon((v as Record<string, unknown>)[k])]) }
  return new Map(entries)
}
