// Case registry: every (case, implementation) cell builds its inputs once, runs a parity gate,
// and returns the function to time. Nothing here measures time; worker.ts hands the cell to tinybench.
import { isDeepStrictEqual } from "node:util"
import { gzipSync, brotliCompressSync } from "node:zlib"
import diff from "microdiff"
import * as notepack from "notepack.io"
import { Encoder as MsgEncoder, Decoder as MsgDecoder } from "@msgpack/msgpack"
import { Packr } from "msgpackr"
import * as cbor from "cbor-x"
import { PatchPack } from "./patchpack.ts"
import { PP_IMPLS, STREAMS } from "./registry.ts"
import { avroType } from "./avro.ts"
import { colyseusFactory, applyChatPatch, Encoder as CEncoder, Decoder as CDecoder } from "./colyseus.ts"
import {
  stateFixtures, makeChat, cloneChat, makeChatStream, makeChatProbes, makeScalePatches, chatTypes, orgTypes,
  type Patch, type ModelName, type ScaleOp,
} from "./model.ts"

export interface Sizes { raw: number, gzip: number, brotli: number }
export interface Parity { ok: boolean, reason?: string }
export interface Cell {
  unit: string
  units: number
  fn: () => unknown
  beforeEach?: () => void
  parity: Parity
  sizes?: Sizes
  /** fixed iteration counts for cells whose per-iteration setup is expensive */
  iterations?: number
  warmupIterations?: number
}
export type CellOrSkip = Cell | { skip: string }

// ---------------------------------------------------------------- helpers

const plain = (v: any) => v === undefined ? undefined : JSON.parse(JSON.stringify(v))

export const compare = (actual: any, expected: any, what: string): Parity => {
  const a = plain(actual), e = plain(expected)
  if (isDeepStrictEqual(a, e)) return { ok: true }
  const d = (a && e && typeof a === "object" && typeof e === "object") ? diff(e, a).slice(0, 3) : [{ expected: e, actual: a }]
  const msg = JSON.stringify(d, (_k, v) => typeof v === "string" && v.length > 60 ? v.slice(0, 60) + "…" : v)
  return { ok: false, reason: `${what}: decoded != input; first diffs (expected→actual): ${msg.slice(0, 400)}` }
}

const guard = (what: string, f: () => Parity): Parity => {
  try { return f() } catch (e: any) { return { ok: false, reason: `${what}: threw ${e?.message ?? e}`.slice(0, 400) } }
}

const toU8 = (b: any): Uint8Array => typeof b === "string" ? Buffer.from(b) : b
const sizesOf = (bufs: any[]): Sizes => {
  const all = Buffer.concat(bufs.map((b) => toU8(b)))
  return { raw: all.length, gzip: gzipSync(all).length, brotli: brotliCompressSync(all).length }
}

// ---------------------------------------------------------------- plain serializers (schema-less + msgpackr records)

interface Serializer { encode(v: any): any, decode(b: any): any }

const serializers: Record<string, () => Serializer> = {
  json: () => ({ encode: (v) => JSON.stringify(v), decode: (b) => JSON.parse(b) }),
  notepack: () => ({ encode: (v) => notepack.encode(v), decode: (b) => notepack.decode(b) }),
  msgpack: () => { const e = new MsgEncoder(), d = new MsgDecoder(); return { encode: (v) => e.encode(v), decode: (b) => d.decode(b) } },
  msgpackr: () => { const p = new Packr({ useRecords: false }); return { encode: (v) => p.pack(v), decode: (b) => p.unpack(b) } },
  // records with structures shared out of band (the schema-like mode): one Packr holds the shared structures
  "msgpackr-rec": () => { const p = new Packr({ structures: [] }); return { encode: (v) => p.pack(v), decode: (b) => p.unpack(b) } },
  cborx: () => { const e = new cbor.Encoder({ useRecords: false }); return { encode: (v) => e.encode(v), decode: (b) => e.decode(b) } },
}


const ppTypes = (model: ModelName, impl: string) => impl === "patchpack" ? (model === "chat" ? chatTypes : orgTypes) : undefined

// ---------------------------------------------------------------- state snapshot

const stateCell = (size: string, dir: "encode" | "decode", impl: string): CellOrSkip => {
  const { model, state } = stateFixtures[size]()
  const expected = plain(state)

  if (PP_IMPLS.includes(impl)) {
    const server = new PatchPack(ppTypes(model, impl))
    server.encodeState(state) // builds the schema once; the timed encode is the snapshot for a joining client
    const buf = server.encodeState(state, true, false)
    const client = new PatchPack()
    const parity = guard("decodeState", () => compare(client.decodeState(buf), expected, "decodeState"))
    return {
      unit: "op", units: 1, parity, sizes: sizesOf([buf]),
      fn: dir === "encode" ? () => server.encodeState(state, true, false) : () => client.decodeState(buf),
    }
  }
  if (impl === "colyseus") {
    const f = colyseusFactory[model]
    const cs = f.to(state)
    const enc = new CEncoder(cs)
    const buf = enc.encodeAll().slice()
    const parity = guard("colyseus decode", () => { const d = new CDecoder(f.empty()); d.decode(buf); return compare(d.state.toJSON(), expected, "decode") })
    return {
      unit: "op", units: 1, parity, sizes: sizesOf([buf]),
      fn: dir === "encode" ? () => enc.encodeAll() : () => new CDecoder(f.empty()).decode(buf),
    }
  }
  if (impl === "avsc") {
    const t = avroType(model)
    const buf = t.toBuffer(state)
    const parity = guard("avsc decode", () => compare(t.fromBuffer(buf), expected, "decode"))
    return { unit: "op", units: 1, parity, sizes: sizesOf([buf]), fn: dir === "encode" ? () => t.toBuffer(state) : () => t.fromBuffer(buf) }
  }
  const s = serializers[impl]()
  const buf = s.encode(state)
  const parity = guard("decode", () => compare(s.decode(buf), expected, "decode"))
  return { unit: "op", units: 1, parity, sizes: sizesOf([buf]), fn: dir === "encode" ? () => s.encode(state) : () => s.decode(buf) }
}

// ---------------------------------------------------------------- patch streams and scaling batches

interface PatchWork {
  base: any               // initial state (class instances)
  patches: Patch[]
  final: any              // expected state after patches (+ probes)
  probes: Patch[]         // parity-only patches applied after the stream
  label: string
}

const streamWork = (kind: "mixed" | "primitive", withOld: boolean): PatchWork => {
  const base = makeChat(50, 1000)
  const final = cloneChat(base)
  const patches = makeChatStream(final, 1000, kind, withOld)
  const probes = makeChatProbes(final)
  return { base, patches, final, probes, label: "" }
}

const scaleWork = (op: ScaleOp, n: number): PatchWork => {
  const base = makeChat(n, n)
  const final = cloneChat(base)
  const patches = makeScalePatches(final, op)
  const probes = makeChatProbes(final)
  return { base, patches, final, probes, label: "" }
}

const patchCell = (work: PatchWork, dir: "encode" | "decode", impl: string, heavySetup: boolean): CellOrSkip => {
  const { base, patches, probes, final } = work
  const fixed = heavySetup ? { iterations: 30, warmupIterations: 5 } : {}

  if (PP_IMPLS.includes(impl)) {
    const types = ppTypes("chat", impl)
    const prime = () => { const s = new PatchPack(types); const b = s.encodeState(base); return { s, b } }
    const { s: server, b: stateBuf } = prime()
    const client = new PatchPack()
    const bufs: any[] = []
    // encode everything first (server side), then decode and compare; keep going after a mismatch so that
    // --time-failing can still time the full stream, but report the first mismatch
    const parity = guard("patch stream", () => {
      client.decodeState(stateBuf)
      const all = [...patches, ...probes]
      const encoded = all.map((p, i) => { try { return server.encodePatch(p) } catch (e: any) { throw new Error(`encodePatch #${i} ${p.op} ${p.path}: ${e.message}`) } })
      bufs.push(...encoded.slice(0, patches.length))
      let first: Parity = { ok: true }
      for (let i = 0; i < all.length; i++) {
        const r = compare(client.decodePatch(encoded[i]), all[i], `patch #${i}${i >= patches.length ? " (probe)" : ""} ${all[i].op} ${all[i].path}`)
        if (!r.ok && first.ok) first = r
      }
      return first
    })
    if (bufs.length < patches.length) return { unit: "patch", units: patches.length, parity, fn: () => 0 }
    let srv: any, cli: any
    return {
      unit: "patch", units: patches.length, parity, sizes: sizesOf(bufs), ...fixed,
      ...(dir === "encode"
        ? { beforeEach: () => { srv = prime().s }, fn: () => { for (const p of patches) srv.encodePatch(p) } }
        : { beforeEach: () => { cli = new PatchPack(); cli.decodeState(stateBuf) }, fn: () => { for (const b of bufs) cli.decodePatch(b) } }),
    }
  }

  if (impl === "colyseus") {
    if (patches.some((p) => "oldValue" in p)) return { skip: "n/a: colyseus deltas carry no oldValue (the decoder keeps previous values locally)" }
    const build = () => { const st = colyseusFactory.chat.to(base); const enc = new CEncoder(st); enc.encodeAll(); enc.discardChanges(); return { st, enc } }
    const { st, enc } = build()
    const full = enc.encodeAll().slice()
    const deltas: Uint8Array[] = []
    const parity = guard("colyseus delta stream", () => {
      const dec = new CDecoder(colyseusFactory.chat.empty())
      dec.decode(full)
      for (const p of [...patches, ...probes]) {
        applyChatPatch(st, p)
        const d = enc.encode().slice()
        enc.discardChanges()
        if (deltas.length < patches.length) deltas.push(d)
        dec.decode(d)
      }
      return compare(dec.state.toJSON(), final, "final state")
    })
    let s2: any, e2: any, dec2: any
    return {
      unit: "patch", units: patches.length, parity, sizes: sizesOf(deltas), ...fixed,
      ...(dir === "encode"
        ? { beforeEach: () => { const b = build(); s2 = b.st; e2 = b.enc }, fn: () => { for (const p of patches) { applyChatPatch(s2, p); e2.encode(); e2.discardChanges() } } }
        : { beforeEach: () => { dec2 = new CDecoder(colyseusFactory.chat.empty()); dec2.decode(full) }, fn: () => { for (const d of deltas) dec2.decode(d) } }),
    }
  }

  if (impl === "avsc") return { skip: "n/a: patch values are polymorphic (a union schema per path would be needed)" }

  const s = serializers[impl]()
  const bufs = patches.map((p) => s.encode(p))
  const parity = guard("patch stream", () => {
    for (let i = 0; i < patches.length; i++) {
      const r = compare(s.decode(bufs[i]), patches[i], `patch #${i}`)
      if (!r.ok) return r
    }
    return { ok: true }
  })
  return {
    unit: "patch", units: patches.length, parity, sizes: sizesOf(bufs),
    fn: dir === "encode" ? () => { for (const p of patches) s.encode(p) } : () => { for (const b of bufs) s.decode(b) },
  }
}

// ---------------------------------------------------------------- schema construction

const schemaCell = (what: string, impl: string): CellOrSkip => {
  const arrays = { ChatState: ["users", "messages"], User: ["name", "status", "disabled"], Message: ["id", "text", "from", "date"] }
  if (impl === "avsc") {
    if (!what.startsWith("types")) return { skip: "n/a" }
    return { unit: "op", units: 1, parity: { ok: true }, fn: () => avroType("chat") }
  }
  if (impl !== "patchpack") return { skip: "n/a" }
  switch (what) {
    case "types-classes": return { unit: "op", units: 1, parity: { ok: true }, fn: () => new PatchPack(chatTypes) }
    case "types-arrays": return { unit: "op", units: 1, parity: { ok: true }, fn: () => new PatchPack(arrays) }
    case "build-small":
    case "build-large": {
      const { state } = stateFixtures[what === "build-small" ? "small" : "large"]()
      return { unit: "op", units: 1, parity: { ok: true }, fn: () => new PatchPack(chatTypes).encodeState(state) }
    }
  }
  return { skip: "unknown" }
}

export const buildCell = (caseId: string, impl: string): CellOrSkip => {
  const [group, a, b, c] = caseId.split("/")
  switch (group) {
    case "state": return stateCell(a, b as any, impl)
    case "stream": {
      const [, kind, withOld] = STREAMS.find(([n]) => n === a)!
      return patchCell(streamWork(kind, withOld), b as any, impl, false)
    }
    case "scale": return patchCell(scaleWork(a as ScaleOp, +b), c as any, impl, true)
    case "schema": return schemaCell(a, impl)
  }
  throw new Error(`unknown case ${caseId}`)
}
