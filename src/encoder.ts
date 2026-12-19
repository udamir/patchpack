import { createBatch } from "./codec/batch"
import type { PatchBatch, PatchLocation, LocationListener } from "./types"
import { PairLayout, IncrementalPairs } from "./codec/pairs"
import type { PairRegistry, PairRegistryOptions, BytePairOptions, BytePairEncoder } from "./types"
import {
  FIXARRAY, FIXMAP, UINT, NULL, UNDEF, FALSE, TRUE, ARRAY, MAP, DECLARED,
  OP_ADD, OP_REPLACE, OP_REMOVE, OP_ADD_KEY, OP_OLD_OFFSET, OP_SHIFT, SAME_PARENT, INDEX_ESCAPE, EPOCH_MASK,
  F_TYPES, F_STRINGS, F_KEYS, F_IDS, F_POOL, F_MAXKEYS, F_ADDKEYS, F_FINGERPRINT, F_EPOCH, KEY_HOLE, DEFAULT_MAX_KEYS,
  MAX_DEPTH, SNAPSHOT, freeIdAllowance, literalToken, refToken,
} from "./codec/tags"
import { DEFAULT_MAX_ARRAY_LENGTH, MAX_RETAINED_WRITER, COMPILE_AFTER } from "./limits"
import { Writer, acquireWriter, releaseWriter } from "./codec/writer"
import { utf8Length, textEncoder, wellFormed } from "./codec/utf8"
import { viewBytes, checkWords } from "./codec/binary"
import { NodeTable, TYPED_NODE, MAP_NODE, ARRAY_NODE, ABSENT, tooDeep } from "./schema/nodes"
import { ServerKeyTable } from "./schema/keys"
import { TypeRegistry, K_MAP, K_DATE, K_BINARY, K_TOJSON, K_PARTIAL, toJSONMethod, readProp, listedProps, protoOf } from "./schema/registry"
import type { TypeInfo } from "./schema/descriptor"
import { encodeTypes, encodeStrings, fingerprint } from "./schema/declarations"
import { compileVerify, compileCreate } from "./codegen"
import { optionsObject, countOption, boolOption, codegenOption, stringsOption, snapshotTypes, ENCODER_OPTIONS } from "./options"
import { resolvePath, type Resolved } from "./path"
import { writeIdRuns, writeKeySection, assembleSnapshot } from "./snapshot/writer"
import { fail } from "./errors"
import type { JsonPatch, AddPatch, ReplacePatch, RemovePatch, EncoderOptions, SnapshotOptions, CodecStats, PreparedField, PreparedObject, PreparedReplacement } from "./types"

interface ObjectAddress {
  readonly identity: object
  readonly parent: number
}

interface FieldAddress extends ObjectAddress {
  readonly pos: number
}

/** a random byte: the starting value of an encoder's session epoch, so that encoders (a restarted server) differ */
const randomByte = (): number =>
  typeof crypto === "object" && typeof crypto.getRandomValues === "function"
    ? crypto.getRandomValues(new Uint8Array(1))[0]!
    : Math.floor(Math.random() * 256)

let epochSource: () => number = randomByte

/** @internal test hook: replaces the source of the encoders' starting epochs (undefined: a random byte) */
export const setEpochSource = (f: (() => number) | undefined): void => {
  epochSource = f ?? randomByte
}

// The keys of an object are counted in one pass that also notes a "toJSON" key, packed into one integer (no
// allocation): keyCount(v) = count * 2 + (TOJSON_KEY when one of the keys is "toJSON").
const TOJSON_KEY = 1

/** the for…in keys of v (as everywhere: see forInKeys), counted and packed with TOJSON_KEY */
const keyCount = (v: object): number => {
  let n = 0
  let json = 0
  for (const k in v) {
    if (k === "toJSON") { json = TOJSON_KEY }
    n++
  }
  return n * 2 + json
}

/** the count of a packed keyCount */
const countOf = (packed: number): number => packed >> 1

/** the number of for…in keys of v when they are the first props in declaration order, else -1 */
const keysInOrder = (v: object, props: readonly string[]): number => {
  let i = 0
  for (const k in v) {
    if (k !== props[i]) { return -1 }
    i++
  }
  return i
}

const isBatch = (patch: JsonPatch | readonly JsonPatch[]): patch is readonly JsonPatch[] => Array.isArray(patch)

const changedWhileEncoding: () => never = () =>
  fail("UNSUPPORTED", "Cannot encode value: an object changed while it was encoded (a getter or toJSON with side effects)")

const tooLarge: (n: number, max: number) => never = (n, max) =>
  fail("LIMIT", `Cannot encode value: array of ${n} items exceeds maxArrayLength ${max}`)

const badKey: (key: string) => never = (key) =>
  fail("UNSUPPORTED", `Cannot encode value: map key ${JSON.stringify(key)} has a lone surrogate`)

/** the snapshot's strings and keys are one string (the pool): it cannot be longer than the engine's longest string */
const poolTooLong: (pooled: number, more: number) => never = (pooled, more) =>
  fail("LIMIT", `Cannot encode snapshot: its strings and map keys total ${pooled + more} UTF-16 units, more than this engine's longest string`)

const bigintUnsupported: () => never = () => fail("UNSUPPORTED", "Cannot encode value: bigint is not supported")

/** The method is read once. If it is absent or shadowed, encode the object itself by its keys. */
const jsonOf = (v: object): unknown => {
  const method = toJSONMethod(v)
  return method === undefined ? v : Reflect.apply(method, v, [])
}

/**
 * a property of an object by a key that for…in listed: an own or inherited enumerable property, so even "__proto__"
 * is read from it (a key that may be missing is read with readProp, or protoKeyValue)
 */
const valueAt = (v: object, key: string): unknown => (v as Record<string, unknown>)[key]

/** the bytes of a binary value (any realm), read without copying */
const binaryBytes = (v: ArrayBufferView | ArrayBufferLike): Uint8Array => {
  try {
    return ArrayBuffer.isView(v) ? viewBytes(v) : new Uint8Array(v)
  } catch {
    // the only TypeError there: a detached buffer (or a view out of the bounds of a shrunk one) cannot be read
    return fail("UNSUPPORTED", "Cannot encode value: a binary value whose buffer is detached or that is out of its buffer's bounds")
  }
}

/** a map value or typed prop that JSON leaves out: undefined, a function or a symbol (absent in the schema) */
const dropped = (x: unknown): boolean => x === undefined || typeof x === "function" || typeof x === "symbol"

/** an object whose prototype is Object.prototype or null: its typed props are read by property access (see TypeRegistry) */
const plainProto = (v: object): boolean => {
  const proto = protoOf(v)
  return proto === Object.prototype || proto === null
}

/**
 * Server side: keeps the schema (node ids, map slots, key table) of the state it encoded, and encodes JSON
 * patches against it into compact messages.
 */
export class PatchEncoder {
  private readonly registry: TypeRegistry
  private readonly types: readonly TypeInfo[]
  private readonly nodes: NodeTable
  private readonly keys: ServerKeyTable
  /** snapshot body and the UTF-8 of its pooled strings */
  private readonly body: Writer
  private readonly poolBytes: Writer
  private readonly declared: Map<string, number> | null
  private readonly declaredMax: number
  private readonly strings: readonly string[]
  private readonly maxArrayLength: number
  private readonly maxKeys: number
  private readonly codegen: boolean
  private readonly sessionCheck: boolean
  private typeBytes: Uint8Array | null
  private stringBytes: Uint8Array | null
  private fingerprint: number
  /** strings and literal keys go to the snapshot pool (snapshot body) instead of inline (patches, values) */
  private toPool: boolean
  private onBind: LocationListener | undefined
  private hasState: boolean
  /** a schema change failed half-way: every call but `reset` throws */
  private poisoned: boolean
  /** reset, snapshot or encode is running (re-entrancy guard) */
  private active: boolean
  private handles?: WeakMap<PreparedField, FieldAddress>
  private objectHandles?: WeakMap<PreparedObject, ObjectAddress>
  /** encodeValue calls running: reset, snapshot and encode throw REENTRANT while one runs */
  private values: number
  /** map keys of a detached value may be key-table references: set only while an oldValue is written */
  private refKeys: boolean
  /** counts resets from a random start: the session */
  private epoch: number
  private lastParent: number
  /** nesting of the detached value being written (detached values have no nodes to carry a depth) */
  private depth: number
  private readonly resolved: Resolved
  // pre-order id runs of a snapshot
  private runs: Int32Array
  private nRuns: number
  private runEnd: number
  /** pooled snapshot strings as one rope, UTF-8 encoded in one call at the end */
  private pool: string

  /** @internal shares the type registry (and its generated code) with other codecs */
  constructor (options: EncoderOptions | undefined, registry: TypeRegistry)
  // the public signature last: what ConstructorParameters gives
  constructor (options?: EncoderOptions)
  constructor (options?: EncoderOptions, registry?: TypeRegistry) {
    const o = optionsObject(options, ENCODER_OPTIONS)
    this.registry = registry ?? TypeRegistry.from(o["types"])
    this.registry.validate()
    this.types = this.registry.types
    this.maxKeys = countOption("maxKeys", o["maxKeys"], DEFAULT_MAX_KEYS)
    this.maxArrayLength = countOption("maxArrayLength", o["maxArrayLength"], DEFAULT_MAX_ARRAY_LENGTH)
    this.keys = new ServerKeyTable(this.maxKeys)
    this.nodes = new NodeTable(this.keys, true)
    this.body = new Writer(1024, false)
    this.poolBytes = new Writer(1024, false)
    const strings = stringsOption(o["strings"])
    this.strings = strings
    this.declared = strings.length ? new Map(strings.map((s, i) => [s, i])) : null
    this.declaredMax = strings.reduce((m, s) => Math.max(m, s.length), 0)
    this.codegen = codegenOption(o["codegen"])
    this.sessionCheck = boolOption("sessionCheck", o["sessionCheck"])
    this.typeBytes = null
    this.stringBytes = null
    this.fingerprint = -1
    this.toPool = false
    this.hasState = false
    this.poisoned = false
    this.active = false
    this.values = 0
    this.refKeys = false
    this.epoch = epochSource()
    this.lastParent = -1
    this.depth = 0
    this.resolved = { parent: -1, pos: -1, key: "" }
    this.runs = new Int32Array(16)
    this.nRuns = 0
    this.runEnd = -1
    this.pool = ""
  }

  public get stats (): CodecStats {
    return { nodes: this.nodes.live, freeIds: this.nodes.heap.n, keys: this.keys.count, types: this.types.length }
  }

  // ------------------------------------------------------------------ public API

  /** starts a new session: rebuilds the schema from `state` and returns its snapshot (clears poisoning) */
  public reset (state: unknown, options?: SnapshotOptions): Uint8Array<ArrayBuffer> {
    return this.resetSession(state, undefined, options)
  }

  /** Start an encoder session and report every live container, including subsequent additions. */
  public bindState (state: unknown, onBind: LocationListener, options?: SnapshotOptions): Uint8Array<ArrayBuffer> {
    if (typeof onBind !== "function") { fail("INVALID_OPTION", "Expected a location listener") }
    return this.resetSession(state, onBind, options)
  }

  private resetSession (state: unknown, listener: LocationListener | undefined, options?: SnapshotOptions): Uint8Array<ArrayBuffer> {
    this.enter("reset", false)
    try {
      const withTypes = snapshotTypes(options)
      this.poisoned = true
      this.onBind = listener
      this.nodes.clear()
      this.hasState = true
      this.epoch++
      // a patch message must not start with the snapshot tag (decode tells a snapshot passed to it by that byte)
      if ((this.epoch & EPOCH_MASK) === SNAPSHOT) { this.epoch++ }
      this.body.reset(MAX_RETAINED_WRITER)
      this.toPool = true
      this.create(this.body, state, -1, 0)
      this.toPool = false
      const snapshot = this.assemble(withTypes, true, true)
      this.poisoned = false
      return snapshot
    } finally {
      // after a failure too: the pool must not keep the state's strings
      this.pool = ""
      this.toPool = false
      this.active = false
    }
  }

  /**
   * Snapshot for a joining client. The first call behaves like `reset`; afterwards it is read-only and throws
   * if `state` diverged from the schema. The same state gives identical bytes.
   */
  public snapshot (state: unknown, options?: SnapshotOptions): Uint8Array<ArrayBuffer> {
    if (!this.hasState) { return this.reset(state, options) }
    this.enter("encode snapshot", true)
    try {
      const withTypes = snapshotTypes(options)
      this.body.reset(MAX_RETAINED_WRITER)
      this.toPool = true
      this.nRuns = 0
      this.runEnd = -1
      this.verify(this.body, state, this.nodes.root, -1, 0)
      this.flushRun()
      this.toPool = false
      // ids 0..live - 1 in pre-order (or no nodes) need no trailer: a decoder allocates them so
      const trivial = this.nRuns === 0 || this.nRuns === 1 && this.runs[0] === 0
      return this.assemble(withTypes, trivial, false)
    } finally {
      this.pool = ""
      this.toPool = false
      this.active = false
    }
  }

  /** @experimental Incremental registrations follow live objects across array shifts. */
  public createBytePairs (options: PairRegistryOptions): BytePairEncoder & PairRegistry {
    this.checkPreparation()
    this.enter("prepare byte pairs", true)
    try {
      const layout = new IncrementalPairs(this.nodes, this.types, options)
      return layout.attach(this.pairCodec(layout), () => {
        this.checkPreparation()
      })
    } finally { this.active = false }
  }

  /** Compile a stable set of typed field pairs for direct byte encoding. */
  public prepareBytePairs (options: BytePairOptions): BytePairEncoder {
    this.checkPreparation()
    this.enter("prepare byte pairs", true)
    let layout: PairLayout
    try { layout = new PairLayout(this.nodes, this.types, options) }
    finally { this.active = false }
    return this.pairCodec(layout)
  }

  private pairCodec (layout: PairLayout): BytePairEncoder {
    const epoch = this.sessionCheck ? this.epoch & EPOCH_MASK : -1
    return {
      maxBytes: count => layout.capacity(count, epoch),
      encode: (words, prefix) => {
        this.enter("encode byte pairs", true)
        const w = acquireWriter()
        try {
          layout.check(this.nodes)
          checkWords(words)
          w.ensure(layout.capacity(words.length, epoch))
          w.pos = layout.write(words, w.buf, w.pos, epoch, prefix)
          return w.finish()
        } finally { releaseWriter(); this.active = false }
      },
      encodeInto: (words, dst, prefix) => {
        this.enter("encode byte pairs", true)
        try {
          layout.check(this.nodes)
          checkWords(words, dst)
          if (dst.length < layout.capacity(words.length, epoch)) { fail("LIMIT", "Byte pair destination is too small") }
          return layout.write(words, dst, 0, epoch, prefix)
        } finally { this.active = false }
      },
    }
  }

  /**
   * Resolve a typed scalar slot once. The handle follows this object if an array
   * ancestor shifts. Removing the object or resetting the encoder invalidates it.
   * Dynamic map slots and container-valued fields use ordinary JSON Patch.
   */
  public prepareField (path: string): PreparedField | undefined {
    this.checkPreparation()
    if (typeof path !== "string") { fail("BAD_PATH", "Cannot prepare a field: path must be a string") }
    const t = this.nodes
    if (t.root < 0) { fail("BAD_PATH", "Cannot prepare a field on a scalar root") }
    const r = this.resolved
    resolvePath(t, this.types, path, false, r)
    if (t.kind[r.parent] !== TYPED_NODE || t.kid(r.parent, r.pos) !== -1) { return undefined }
    return this.registerPreparedField(this.addressOf(r.parent), r.pos)
  }

  private resolveContainer (path: string): number {
    this.checkPreparation()
    if (typeof path !== "string") { fail("BAD_PATH", "Expected a JSON Pointer string") }
    const t = this.nodes
    if (t.root < 0 || path === "") { return t.root }
    const r = this.resolved
    resolvePath(t, this.types, path, false, r)
    return t.kid(r.parent, r.pos)
  }

  /** Resolve a live object or array by JSON Pointer for batch edits. The empty string selects the root. */
  public location (path: string): PatchLocation {
    const id = this.resolveContainer(path)
    if (id < 0) { fail("BAD_PATH", "A patch location must refer to an object or array") }
    return this.locationOf(id)
  }

  /** Resolve the parent once when preparing several fields on the same typed object. */
  public prepareObject (path: string): PreparedObject | undefined {
    const parent = this.resolveContainer(path)
    if (parent < 0 || this.nodes.kind[parent] !== TYPED_NODE) { return undefined }
    const object = {} as PreparedObject
    const handles = this.objectHandles ??= new WeakMap()
    handles.set(object, this.addressOf(parent))
    return object
  }

  /** Prepare a present scalar by unescaped field name without traversing its parent path again. */
  public prepareObjectField (object: PreparedObject, key: string): PreparedField | undefined {
    this.checkPreparation()
    const address = this.objectHandles?.get(object)
    const t = this.nodes
    if (!address || t.identities?.[address.parent] !== address.identity) {
      fail("BAD_PATH", "Cannot prepare a field: stale or foreign object")
    }
    const pos = this.types[t.type[address.parent]!]!.propIndex.get(key)
    if (pos === undefined || t.kid(address.parent, pos) !== -1) { return undefined }
    return this.registerPreparedField(address, pos)
  }

  private checkPreparation (): void {
    if (this.active || this.values > 0) { this.enter("prepare field", true) }
    if (!this.hasState || this.poisoned) { fail("POISONED", "Cannot prepare a field without a healthy session") }
  }

  private addressOf (parent: number): ObjectAddress {
    return { identity: this.locationOf(parent), parent }
  }

  private registerPreparedField (address: ObjectAddress, pos: number): PreparedField {
    const field = {} as PreparedField
    const handles = this.handles ??= new WeakMap()
    handles.set(field, { identity: address.identity, parent: address.parent, pos })
    return field
  }

  /** Queue direct and pointer operations in wire order. No shared writer is held between calls. */
  public beginBatch (): PatchBatch {
    this.checkPreparation()
    return createBatch((ops, locations, keys, values, old) => {
      this.enter("encode batch", true)
      const w = acquireWriter()
      try {
        this.lastParent = -1
        if (this.sessionCheck) { w.u8(this.epoch & EPOCH_MASK) }
        const t = this.nodes
        for (let i = 0; i < ops.length; i++) {
          const op = ops[i]!
          const value = values[i]
          if (op < 0) { this.op(w, value as JsonPatch); continue }
          const location = locations[i]
          const parent = location?.index
          if (!location || typeof parent !== "number" || !Number.isInteger(parent) || parent < 0 ||
            parent >= t.nextId || t.identities?.[parent] !== location) {
            fail("BAD_PATH", "Stale or foreign patch location")
          }
          const key = keys[i]!
          const kind = t.kind[parent]
          let pos: number
          if (kind === MAP_NODE) {
            if (typeof key !== "string") { fail("BAD_PATH", "Map keys must be strings") }
            pos = t.slotOf(parent, key)
          } else {
            const size = t.size[parent]!
            if (kind === ARRAY_NODE) {
              pos = key === "-" && op === OP_ADD ? size : typeof key === "number" ? key : -1
            } else {
              pos = typeof key === "number" ? key : typeof key === "string" ? location.fields![key] ?? -1 : -1
            }
            if (!Number.isInteger(pos) || pos < 0 || pos >= size && !(pos === size && kind === ARRAY_NODE && op === OP_ADD)) {
              fail("BAD_PATH", "Invalid patch location slot")
            }
          }
          if (op !== OP_ADD) {
            if (pos < 0 || t.kid(parent, pos) === ABSENT) { fail("BAD_PATH", "Missing patch location target") }
            if (op === OP_REPLACE && old[i] === undefined && t.kid(parent, pos) === -1 &&
              (typeof value === "number" || typeof value === "string" || typeof value === "boolean" || value === null)) {
              this.writeScalar(w, parent, pos, value)
              continue
            }
          }
          this.edit(w, op, parent, pos, key as string, value, old[i])
        }
        const out = w.finish()
        this.poisoned = false
        return out
      } finally { releaseWriter(); this.active = false }
    })
  }

  /** Encode ordinary patches and handle-based scalar replacements in input order. */
  public encodePrepared (patches: readonly (JsonPatch | PreparedReplacement)[]): Uint8Array<ArrayBuffer> {
    this.enter("encode prepared patch", true)
    const w = acquireWriter()
    try {
      if (!this.hasState) { fail("POISONED", "Cannot encode patch: no session (call reset(state) first)") }
      this.lastParent = -1
      if (this.sessionCheck) { w.u8(this.epoch & EPOCH_MASK) }
      for (let i = 0; i < patches.length; i++) {
        const patch = patches[i]
        if (typeof patch === "object" && patch !== null && "field" in patch) { this.replacePrepared(w, patch) }
        else { this.op(w, patch) }
      }
      const out = w.finish()
      this.poisoned = false
      return out
    } finally {
      releaseWriter()
      this.active = false
    }
  }

  private replacePrepared (w: Writer, patch: PreparedReplacement): void {
    const field = this.handles?.get(patch.field)
    const t = this.nodes
    if (!field || t.identities?.[field.parent] !== field.identity || t.kid(field.parent, field.pos) !== -1) {
      fail("BAD_PATH", "Cannot encode prepared patch: stale, foreign or non-scalar field")
    }
    const { parent, pos } = field
    const value = patch.value
    const kind = typeof value
    if (value !== null && kind !== "number" && kind !== "string" && kind !== "boolean") {
      fail("UNSUPPORTED", "Prepared replacements require a defined scalar")
    }
    this.writeScalar(w, parent, pos, value)
  }

  private writeScalar (w: Writer, parent: number, pos: number, value: unknown): void {
    if (typeof value === "number" && parent < 16384 && pos < INDEX_ESCAPE) {
      this.poisoned = true
      w.ensure(6)
      const b = w.buf
      let p = w.pos
      if (parent === this.lastParent) { b[p++] = (OP_REPLACE << OP_SHIFT) | SAME_PARENT | pos }
      else {
        b[p++] = (OP_REPLACE << OP_SHIFT) | pos
        if (parent < 128) { b[p++] = parent }
        else { b[p++] = parent | 128; b[p++] = parent >> 7 }
        this.lastParent = parent
      }
      if ((value >>> 0) !== value || value >= 256) { w.pos = p; w.num(value); return }
      if (value < 128) { b[p++] = value }
      else { b[p++] = UINT; b[p++] = value; b[p++] = 1 }
      w.pos = p
      return
    }
    this.writePatchHeader(w, OP_REPLACE, parent, pos)

    this.poisoned = true
    if (typeof value === "number") { w.num(value) }
    else if (typeof value === "string") { this.string(w, value) }
    else { w.u8(value === null ? NULL : value ? TRUE : FALSE) }
  }

  /** encodes one patch or a batch into one message and applies it to the schema */
  public encode (patch: JsonPatch | readonly JsonPatch[]): Uint8Array<ArrayBuffer> {
    this.enter("encode patch", true)
    const w = acquireWriter()
    try {
      if (!this.hasState) { fail("POISONED", "Cannot encode patch: no session (call reset(state) first)") }
      this.lastParent = -1
      if (this.sessionCheck) { w.u8(this.epoch & EPOCH_MASK) }
      if (isBatch(patch)) {
        for (let i = 0; i < patch.length; i++) { this.op(w, patch[i]) }
      } else {
        this.op(w, patch)
      }
      // the message first: an allocation that fails there leaves the encoder poisoned (its schema has the ops)
      const out = w.finish()
      this.poisoned = false
      return out
    } finally {
      releaseWriter()
      this.active = false
    }
  }

  /**
   * Encodes a value without changing the schema (detached). The value is self-contained: declared types and
   * strings apply, map keys are written as literals (never as references into the session key table), so any
   * decoder with the same declared types and strings decodes it, at any point of the session or without one.
   */
  public encodeValue (value: unknown): Uint8Array<ArrayBuffer> {
    // may run inside reset / snapshot / encode (from a toJSON, a getter or a Proxy trap): their mode is restored afterwards
    const toPool = this.toPool
    const refKeys = this.refKeys
    const depth = this.depth
    const w = acquireWriter()
    this.values++
    try {
      this.toPool = false
      this.refKeys = false
      this.depth = 0
      this.detached(w, value)
      return w.finish()
    } finally {
      this.values--
      releaseWriter()
      this.toPool = toPool
      this.refKeys = refKeys
      this.depth = depth
    }
  }

  private enter (what: string, healthy: boolean): void {
    if (this.active || this.values > 0) {
      fail("REENTRANT", `Cannot ${what}: reset, snapshot, encode or encodeValue of this encoder is running (called from code that runs during encoding: a toJSON, a getter or a Proxy trap)`)
    }
    if (healthy && this.poisoned) {
      fail("POISONED", `Cannot ${what}: an earlier error left the schema half-updated (call reset(state))`)
    }
    this.active = true
  }

  // ------------------------------------------------------------------ patches

  private writePatchHeader (w: Writer, code: number, parent: number, pos: number): void {
    // header: op byte, parent id, escaped index
    const idx = pos < INDEX_ESCAPE ? pos : INDEX_ESCAPE
    w.ensure(11) // the op byte and two varints of values below 2^31 (at most 5 bytes each)
    if (parent === this.lastParent) {
      w.buf[w.pos++] = (code << OP_SHIFT) | SAME_PARENT | idx
    } else {
      w.buf[w.pos++] = (code << OP_SHIFT) | idx
      w.varint(parent)
      this.lastParent = parent
    }
    if (idx === INDEX_ESCAPE) { w.varint(pos - INDEX_ESCAPE) }

  }

  private op (w: Writer, patch: JsonPatch | undefined): void {
    if (this.nodes.root < 0) { fail("BAD_PATH", "Cannot encode patch: the state is not an object or array") }
    if (typeof patch !== "object" || patch === null) { fail("UNSUPPORTED", "Cannot encode patch: a patch must be an object") }
    // every field is read once (a patch may be a Proxy or have getters): what is encoded is what is applied
    const op = patch.op
    const base = op === "replace" ? OP_REPLACE : op === "add" ? OP_ADD : op === "remove" ? OP_REMOVE
      : fail("UNSUPPORTED", `Cannot encode patch: unsupported op ${JSON.stringify(op)} (add, replace and remove are supported)`)
    const path = patch.path
    if (typeof path !== "string") { fail("BAD_PATH", "Cannot encode patch: path must be a string") }
    if (path === "") { fail("BAD_PATH", "Cannot encode patch: the root cannot be replaced by a patch (call reset(state))") }
    const t = this.nodes
    const r = this.resolved
    resolvePath(t, this.types, path, base === OP_ADD, r)
    const parent = r.parent
    const pos = r.pos
    const oldValue = base === OP_ADD ? undefined : (patch as ReplacePatch | RemovePatch).oldValue
    const value = base === OP_REMOVE ? undefined : (patch as AddPatch | ReplacePatch).value
    this.edit(w, base, parent, pos, r.key, value, oldValue)
  }

  private edit (w: Writer, base: number, parent: number, pos: number, key: string, value: unknown, oldValue: unknown): void {
    const t = this.nodes
    if (pos < 0 && !wellFormed(key)) { badKey(key) }
    const kind = t.kind[parent]
    if (kind === ARRAY_NODE && base === OP_ADD && t.size[parent]! >= this.maxArrayLength) { tooLarge(t.size[parent]! + 1, this.maxArrayLength) }
    const withOld = oldValue !== undefined
    const code = pos < 0 ? OP_ADD_KEY : withOld ? base + OP_OLD_OFFSET : base

    this.writePatchHeader(w, code, parent, pos < 0 ? 0 : pos)

    this.poisoned = true
    if (pos < 0) {
      const keyId = this.patchKey(w, key)
      this.create(w, value, parent, t.mapAppend(parent, key, keyId))
      return
    }
    if (base === OP_REMOVE) {
      t.clearKid(parent, pos)
      if (kind === ARRAY_NODE) {
        t.arrayRemove(parent, pos)
      } else if (kind === MAP_NODE) {
        t.mapRemove(parent, pos)
      } else {
        t.setKid(parent, pos, ABSENT)
      }
    } else {
      if (kind === ARRAY_NODE && base === OP_ADD) {
        t.arrayInsert(parent, pos)
      } else {
        t.clearKid(parent, pos)
      }
      this.create(w, value, parent, pos)
    }
    if (withOld) { this.oldValue(w, oldValue) }
  }

  /** an oldValue: detached, but its map keys may be key-table references (only while it is written) */
  private oldValue (w: Writer, v: unknown): void {
    this.depth = 0
    this.refKeys = true
    try {
      this.detached(w, v)
    } finally {
      this.refKeys = false
    }
  }

  // ------------------------------------------------------------------ values: shared pieces

  /** @internal a string value */
  public string (w: Writer, s: string): void {
    if (this.declared !== null && s.length <= this.declaredMax) {
      const i = this.declared.get(s)
      if (i !== undefined) {
        w.u8(DECLARED)
        w.varint(i)
        return
      }
    }
    if (this.toPool) {
      w.strTag(s.length)
      // a trailing high surrogate must not pair with the next pooled string: it is written as U+FFFD anyway
      const last = s.charCodeAt(s.length - 1)
      try {
        this.pool += last >= 0xd800 && last < 0xdc00 ? s.slice(0, -1) + "\ufffd" : s
      } catch {
        poolTooLong(this.pool.length, s.length)
      }
    } else {
      w.str(s)
    }
  }

  /** a primitive value (anything but a non-null object); functions and symbols are undefined */
  private prim (w: Writer, v: unknown): void {
    switch (typeof v) {
      case "string": this.string(w, v); return
      case "number": w.num(v); return
      case "boolean": w.u8(v ? TRUE : FALSE); return
      case "bigint": return bigintUnsupported()
      default: w.u8(v === null ? NULL : UNDEF)
    }
  }

  /** @internal a typed prop that is not a string, number or non-null object: undefined-like values mark it absent */
  public propPrim (w: Writer, v: unknown, id: number, pos: number): void {
    switch (typeof v) {
      case "boolean": w.u8(v ? TRUE : FALSE); return
      case "object": w.u8(NULL); return
      case "bigint": return bigintUnsupported()
      default:
        // undefined, a function or a symbol
        w.u8(UNDEF)
        this.nodes.setKid(id, pos, ABSENT)
    }
  }

  /** literal key: its token, then the bytes (inline: UTF-8 bytes; pooled: UTF-16 units, the token counts units) */
  private literalKey (w: Writer, key: string): void {
    const n = key.length
    if (this.toPool) {
      w.varint(literalToken(n))
      try {
        this.pool += key
      } catch {
        poolTooLong(this.pool.length, n)
      }
    } else {
      w.varint(literalToken(utf8Length(key)))
      w.utf8(key, n)
    }
  }

  /** key of a new slot in a patch value: a table ref if the key is there, else a literal that may enter it */
  private patchKey (w: Writer, key: string): number {
    const keys = this.keys
    const id = keys.idOf.get(key)
    if (id !== undefined) {
      keys.refs[id]!++
      w.varint(refToken(id))
      return id
    }
    if (!wellFormed(key)) { badKey(key) }
    this.literalKey(w, key)
    return keys.accepts(key) ? keys.add(key) : -1
  }

  // ------------------------------------------------------------------ create mode (reset, patch values)

  /** @internal writes a value and creates its nodes (pre-order, lowest-free ids) under parent/pos (-1 = root) */
  public create (w: Writer, v: unknown, parent: number, pos: number): void {
    if (typeof v !== "object" || v === null) {
      if (v !== undefined && typeof v !== "function" && typeof v !== "symbol") {
        this.prim(w, v)
      } else {
        w.u8(UNDEF)
        // an undefined prop or map value is absent; an array keeps undefined items
        if (parent >= 0 && this.nodes.kind[parent] !== ARRAY_NODE) { this.nodes.setKid(parent, pos, ABSENT) }
      }
      return
    }
    if (Array.isArray(v)) {
      this.createArray(w, v, parent, pos)
      return
    }
    const r = this.registry.classify(v)
    if (r >= 0) {
      this.createTyped(w, this.types[r]!, v, parent, pos)
      return
    }
    switch (r) {
      case K_MAP: this.createMap(w, v, parent, pos, true); return
      case K_TOJSON: this.createJSON(w, jsonOf(v), parent, pos); return
      default:
        if (r <= K_PARTIAL) {
          this.createPartial(w, this.types[K_PARTIAL - r]!, v, parent, pos)
        } else {
          this.leaf(w, v, r)
        }
    }
  }

  /** the result of a toJSON call: classified without calling toJSON again */
  private createJSON (w: Writer, v: unknown, parent: number, pos: number): void {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      this.create(w, v, parent, pos)
      return
    }
    const r = this.registry.classifyResult(v)
    if (r >= 0) {
      this.createTyped(w, this.types[r]!, v, parent, pos)
    } else if (r === K_MAP) {
      this.createMap(w, v, parent, pos, false)
    } else if (r <= K_PARTIAL) {
      this.createPartial(w, this.types[K_PARTIAL - r]!, v, parent, pos)
    } else {
      this.leaf(w, v, r)
    }
  }

  private leaf (w: Writer, v: object, kind: number): void {
    if (kind === K_DATE) {
      w.date(v as Date)
      return
    }
    w.binary(binaryBytes(v as ArrayBufferView | ArrayBufferLike))
  }

  private locationOf (id: number): PatchLocation {
    const t = this.nodes
    const identities = t.identities ??= []
    return identities[id] ??= Object.freeze({
      index: id,
      fields: t.kind[id] === TYPED_NODE ? this.types[t.type[id]!]!.fields : undefined,
    }) as PatchLocation
  }

  private bindNode (value: object, id: number, parent: number, pos: number, listener: LocationListener): void {
    const t = this.nodes
    const location = this.locationOf(id)
    const key = parent < 0 ? undefined : t.kind[parent] === ARRAY_NODE ? pos :
      t.kind[parent] === MAP_NODE ? t.mapOf(parent).keys[pos]! : this.types[t.type[parent]!]!.props[pos]!
    listener(value, location, parent < 0 ? undefined : t.identities![parent], key)
  }

  /** @internal allocates a typed node and writes its header */
  public typedNode (w: Writer, v: object, ti: number, props: number, parent: number, pos: number): number {
    const t = this.nodes
    const id = t.nextFree()
    t.init(id, TYPED_NODE, ti, props, parent, pos)
    if (this.onBind) { this.bindNode(v, id, parent, pos, this.onBind) }
    w.typed(ti)
    return id
  }

  private createTyped (w: Writer, type: TypeInfo, v: object, parent: number, pos: number): void {
    if (this.codegen) {
      const f = type.create
      if (f !== null) {
        f(this, w, v, parent, pos)
        return
      }
      if (++type.uses >= COMPILE_AFTER && !type.interpreted) { type.create = compileCreate(type) }
    }
    const id = this.typedNode(w, v, type.index, type.props.length, parent, pos)
    const props = type.props
    for (let i = 0; i < props.length; i++) {
      this.create(w, readProp(v, props[i]!), id, i)
    }
  }

  /** a typed object (K_PARTIAL) whose props are read only when for…in lists them */
  private createPartial (w: Writer, type: TypeInfo, v: object, parent: number, pos: number): void {
    const id = this.typedNode(w, v, type.index, type.props.length, parent, pos)
    const props = type.props
    const listed = listedProps(type, v)
    for (let i = 0; i < props.length; i++) {
      this.create(w, listed[i] ? valueAt(v, props[i]!) : undefined, id, i)
    }
  }

  private createArray (w: Writer, v: unknown[], parent: number, pos: number): void {
    const n = v.length
    if (n > this.maxArrayLength) { tooLarge(n, this.maxArrayLength) }
    const t = this.nodes
    const id = t.nextFree()
    t.init(id, ARRAY_NODE, 0, n, parent, pos)
    if (this.onBind) { this.bindNode(v, id, parent, pos, this.onBind) }
    w.header(FIXARRAY, ARRAY, n)
    for (let i = 0; i < n; i++) {
      this.create(w, v[i], id, i)
    }
  }

  /** `json`: an own toJSON method is called (false for the result of a toJSON call) */
  private createMap (w: Writer, v: object, parent: number, pos: number, json: boolean): void {
    const c = keyCount(v)
    if (c & TOJSON_KEY && json) {
      const method = toJSONMethod(v)
      if (method !== undefined) {
        this.createJSON(w, Reflect.apply(method, v, []), parent, pos)
        return
      }
    }
    const n = countOf(c)
    const t = this.nodes
    const id = t.nextFree()
    t.init(id, MAP_NODE, 0, 0, parent, pos)
    if (this.onBind) { this.bindNode(v, id, parent, pos, this.onBind) }
    w.header(FIXMAP, MAP, n)
    let written = 0
    for (const k in v) {
      this.create(w, valueAt(v, k), id, t.mapAppend(id, k, this.patchKey(w, k)))
      written++
    }
    if (written !== n) { changedWhileEncoding() }
  }

  // ------------------------------------------------------------------ verify mode (snapshot of an existing schema)

  /** @internal writes a value against its existing node `id` (-1: none, ABSENT: absent prop); never changes the schema */
  public verify (w: Writer, v: unknown, id: number, parent: number, pos: number): void {
    if (typeof v !== "object" || v === null) {
      this.verifyPrim(w, v, id, parent, pos)
      return
    }
    if (Array.isArray(v)) {
      this.verifyArray(w, v, id, parent, pos)
      return
    }
    const k = this.registry.kindOf(v)
    if (k === K_TOJSON) {
      this.verifyJSON(w, jsonOf(v), id, parent, pos)
      return
    }
    if (k !== K_MAP) {
      if (id !== -1) { this.mismatch(parent, pos) }
      this.leaf(w, v, k)
      return
    }
    this.verifyContainer(w, v, id, parent, pos, true)
  }

  /**
   * @internal a value that is not an object, against the kid at its position: a defined value must have no node
   * and not be an absent prop; an undefined-like value in a typed node must be an absent prop
   */
  public verifyPrim (w: Writer, v: unknown, id: number, parent: number, pos: number): void {
    switch (typeof v) {
      case "number":
        if (id !== -1) { this.mismatch(parent, pos) }
        w.num(v)
        return
      case "string":
        if (id !== -1) { this.mismatch(parent, pos) }
        this.string(w, v)
        return
      case "boolean":
        if (id !== -1) { this.mismatch(parent, pos) }
        w.u8(v ? TRUE : FALSE)
        return
      case "object":
        if (id !== -1) { this.mismatch(parent, pos) }
        w.u8(NULL)
        return
      case "bigint": return bigintUnsupported()
      default:
        // undefined, a function or a symbol: absent in a typed node or map, kept in an array
        if (id >= 0 || id === -1 && parent >= 0 && this.nodes.kind[parent] !== ARRAY_NODE) { this.mismatch(parent, pos) }
        w.u8(UNDEF)
    }
  }

  /**
   * the result of a toJSON call: verified without calling toJSON again (an object that kindOf finds K_TOJSON is a
   * container, which its node says to be typed or a map)
   */
  private verifyJSON (w: Writer, v: unknown, id: number, parent: number, pos: number): void {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      this.verify(w, v, id, parent, pos)
      return
    }
    const k = this.registry.kindOf(v)
    if (k === K_DATE || k === K_BINARY) {
      if (id !== -1) { this.mismatch(parent, pos) }
      this.leaf(w, v, k)
      return
    }
    this.verifyContainer(w, v, id, parent, pos, false)
  }

  private verifyArray (w: Writer, v: unknown[], id: number, parent: number, pos: number): void {
    const t = this.nodes
    if (id < 0 || t.kind[id] !== ARRAY_NODE) { this.mismatch(parent, pos) }
    const n = v.length
    if (n !== t.size[id]) {
      fail("OUT_OF_SYNC", `Cannot encode snapshot: array length differs from the schema on path ${this.pathTo(parent, pos)} (pass the state the encoded patches produced)`)
    }
    // n equals the schema's length, which creation and `add` keep within maxArrayLength
    this.run(id)
    w.header(FIXARRAY, ARRAY, n)
    const kids = t.kids[id] as number[] | null
    for (let i = 0; i < n; i++) {
      this.verify(w, v[i], kids === null ? -1 : kids[i]!, id, i)
    }
  }

  /**
   * an object (map or typed) against node `id`; `json`: a toJSON method that for…in lists is called (false for the
   * result of a toJSON call)
   */
  private verifyContainer (w: Writer, v: object, id: number, parent: number, pos: number, json: boolean): void {
    const t = this.nodes
    if (id >= 0 && t.kind[id] === TYPED_NODE) {
      const type = this.types[t.type[id]!]!
      // the usual case: the keys are the props in declaration order (so none is outside the type, and property
      // access reads what for…in lists); a type with a "toJSON" prop takes the general case
      if (!type.json && keysInOrder(v, type.props) === type.props.length) {
        this.run(id)
        this.verifyProps(w, type, v, id)
      } else {
        this.verifyTypedObject(w, type, v, id, parent, pos, json)
      }
      return
    }
    const keys = new Set<string>()
    for (const key in v) { keys.add(key) }
    if (json && keys.has("toJSON")) {
      const method = toJSONMethod(v)
      if (method !== undefined) {
        this.verifyJSON(w, Reflect.apply(method, v, []), id, parent, pos)
        return
      }
    }
    if (id < 0 || t.kind[id] !== MAP_NODE) { this.mismatch(parent, pos) }
    this.verifyMap(w, v, id, keys)
  }

  /** a typed object's props by property access, by generated code once the type is used enough */
  private verifyProps (w: Writer, type: TypeInfo, v: object, id: number): void {
    const f = this.codegen ? type.verify : null
    if (f !== null) {
      f(this, w, v, id, this.nodes.kids[id]!)
    } else {
      if (this.codegen && ++type.uses >= COMPILE_AFTER && !type.interpreted) { type.verify = compileVerify(type) }
      this.verifyTyped(w, type, v, id, null)
    }
  }

  /**
   * an object against a typed node whose keys are not its props in declaration order: some are missing,
   * in another order, outside the type or "toJSON"
   */
  private verifyTypedObject (w: Writer, type: TypeInfo, v: object, id: number, parent: number, pos: number, json: boolean): void {
    let n = 0
    let extra = false
    let toJSON = false
    for (const k in v) {
      n++
      if (k === "toJSON") { toJSON = true }
      if (!type.propIndex.has(k)) { extra = true }
    }
    if (json && toJSON) {
      const method = toJSONMethod(v)
      if (method !== undefined) {
        this.verifyJSON(w, Reflect.apply(method, v, []), id, parent, pos)
        return
      }
    }
    this.run(id)
    if (n === type.props.length && !extra || plainProto(v)) {
      // all its keys are the props, or its prototype is Object.prototype or null: by property access (see TypeRegistry)
      this.verifyProps(w, type, v, id)
    } else {
      this.verifyTyped(w, type, v, id, listedProps(type, v))
    }
    // a key outside the type whose value JSON keeps (not undefined, a function or a symbol) is not in the schema
    if (extra) { this.extraProps(type, v) }
  }

  /** `listed`: only the props that for…in lists are read (null: every prop, by property access) */
  private verifyTyped (w: Writer, type: TypeInfo, v: object, id: number, listed: boolean[] | null): void {
    w.typed(type.index)
    const props = type.props
    const kids = this.nodes.kids[id] as number[] | null
    for (let i = 0; i < props.length; i++) {
      const x = listed === null ? readProp(v, props[i]!) : listed[i] ? valueAt(v, props[i]!) : undefined
      this.verify(w, x, kids === null ? -1 : kids[i]!, id, i)
    }
  }

  private extraProps (type: TypeInfo, v: object): void {
    for (const k in v) {
      if (!type.propIndex.has(k) && !dropped(valueAt(v, k))) {
        fail("OUT_OF_SYNC", `Cannot encode snapshot: property "${k}" is not in type "${type.name}" (pass the state the encoded patches produced)`)
      }
    }
  }

  private verifyMap (w: Writer, v: object, id: number, suppliedKeys: Set<string>): void {
    const t = this.nodes
    const m = t.mapOf(id)
    const keys = m.keys
    const keyIds = m.keyIds
    const kids = t.kids[id] as number[] | null
    this.run(id)
    w.header(FIXMAP, MAP, keys.length)
    for (let s = 0; s < keys.length; s++) {
      const key = keys[s]
      if (key === undefined) {
        w.u8(KEY_HOLE)
        continue
      }
      if (keyIds[s]! >= 0) {
        w.varint(refToken(keyIds[s]!))
      } else {
        this.literalKey(w, key)
      }
      const x = suppliedKeys.delete(key) ? valueAt(v, key) : undefined
      this.verify(w, x, kids === null ? -1 : kids[s]!, id, s)
    }
    for (const k of suppliedKeys) {
      if (!dropped(valueAt(v, k))) {
        fail("OUT_OF_SYNC", `Cannot encode snapshot: key "${k}" is not in the schema on path ${this.pathTo(t.parent[id]!, t.pos[id]!)} (pass the state the encoded patches produced)`)
      }
    }
  }

  /** @internal */
  public mismatch (parent: number, pos: number): never {
    return fail("OUT_OF_SYNC", `Cannot encode snapshot: the state differs from the schema on path ${this.pathTo(parent, pos)} (pass the state the encoded patches produced)`)
  }

  /** extends the pre-order id runs with the next visited node */
  private run (id: number): void {
    if (id === this.runEnd) {
      this.runEnd++
      return
    }
    this.flushRun()
    this.runs[2 * this.nRuns] = id
    this.runs[2 * this.nRuns + 1] = 0
    this.runEnd = id + 1
  }

  private flushRun (): void {
    if (this.runEnd < 0) { return }
    const i = 2 * this.nRuns
    this.runs[i + 1] = this.runEnd - this.runs[i]!
    this.nRuns++
    if (2 * this.nRuns + 2 > this.runs.length) {
      const next = new Int32Array(this.runs.length * 2)
      next.set(this.runs)
      this.runs = next
    }
    this.runEnd = -1
  }

  /** JSON pointer of position `pos` under `parent` (parent -1 = the root itself, path "") */
  private pathTo (parent: number, pos: number): string {
    if (parent < 0) { return "" }
    const t = this.nodes
    return this.pathTo(t.parent[parent]!, t.pos[parent]!) + "/" + t.segment(this.types, parent, pos)
  }

  // ------------------------------------------------------------------ detached mode (oldValue, encodeValue)

  private detached (w: Writer, v: unknown): void {
    if (typeof v !== "object" || v === null) {
      this.prim(w, v)
    } else if (Array.isArray(v)) {
      this.detachedArray(w, v)
    } else {
      const r = this.registry.classify(v)
      if (r === K_TOJSON) {
        this.detachedJSON(w, jsonOf(v))
      } else {
        this.detachedObject(w, v, r, true)
      }
    }
  }

  /** the result of a toJSON call: classified without calling toJSON again */
  private detachedJSON (w: Writer, v: unknown): void {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      this.detached(w, v)
    } else {
      this.detachedObject(w, v, this.registry.classifyResult(v), false)
    }
  }

  private detachedArray (w: Writer, v: unknown[]): void {
    const n = v.length
    if (n > this.maxArrayLength) { tooLarge(n, this.maxArrayLength) }
    if (++this.depth > MAX_DEPTH) { tooDeep("encode value") }
    w.header(FIXARRAY, ARRAY, n)
    for (let i = 0; i < n; i++) { this.detached(w, v[i]) }
    this.depth--
  }

  private detachedObject (w: Writer, v: object, r: number, json: boolean): void {
    if (r >= 0) {
      const props = this.types[r]!.props
      if (++this.depth > MAX_DEPTH) { tooDeep("encode value") }
      w.typed(r)
      for (let i = 0; i < props.length; i++) { this.detached(w, readProp(v, props[i]!)) }
      this.depth--
    } else if (r === K_MAP) {
      this.detachedMap(w, v, json)
    } else if (r <= K_PARTIAL) {
      this.detachedPartial(w, this.types[K_PARTIAL - r]!, v)
    } else {
      this.leaf(w, v, r)
    }
  }

  /** a typed object (K_PARTIAL) whose props are read only when for…in lists them */
  private detachedPartial (w: Writer, type: TypeInfo, v: object): void {
    const props = type.props
    const listed = listedProps(type, v)
    if (++this.depth > MAX_DEPTH) { tooDeep("encode value") }
    w.typed(type.index)
    for (let i = 0; i < props.length; i++) { this.detached(w, listed[i] ? valueAt(v, props[i]!) : undefined) }
    this.depth--
  }

  private detachedMap (w: Writer, v: object, json: boolean): void {
    const c = keyCount(v)
    if (c & TOJSON_KEY && json) {
      const method = toJSONMethod(v)
      if (method !== undefined) {
        this.detachedJSON(w, Reflect.apply(method, v, []))
        return
      }
    }
    const n = countOf(c)
    if (++this.depth > MAX_DEPTH) { tooDeep("encode value") }
    w.header(FIXMAP, MAP, n)
    const idOf = this.refKeys && this.keys.count ? this.keys.idOf : null
    let written = 0
    for (const k in v) {
      const id = idOf === null ? undefined : idOf.get(k)
      if (id !== undefined) {
        w.varint(refToken(id))
      } else {
        if (!wellFormed(k)) { badKey(k) }
        this.literalKey(w, k)
      }
      this.detached(w, valueAt(v, k))
      written++
    }
    if (written !== n) { changedWhileEncoding() }
    this.depth--
  }

  // ------------------------------------------------------------------ snapshot assembly

  /** `fresh`: a reset snapshot, whose literal keys enter the key table as in patch values (no key section) */
  private assemble (withTypes: boolean, trivialIds: boolean, fresh: boolean): Uint8Array<ArrayBuffer> {
    const t = this.nodes
    const keys = this.keys
    const declares = this.types.length > 0 || this.strings.length > 0
    let flags = 0
    if (withTypes && this.types.length) { flags |= F_TYPES }
    if (withTypes && this.strings.length) { flags |= F_STRINGS }
    if (!withTypes && declares) { flags |= F_FINGERPRINT }
    if (this.sessionCheck) { flags |= F_EPOCH }
    if (this.maxKeys !== DEFAULT_MAX_KEYS) { flags |= F_MAXKEYS }
    if (keys.count) { flags |= fresh ? F_ADDKEYS : F_KEYS }
    if (!trivialIds) { flags |= F_IDS }
    const pool = this.poolBytes
    pool.reset(MAX_RETAINED_WRITER)
    if (this.pool.length) {
      pool.ensureUtf8(0, this.pool, this.pool.length)
      pool.pos = textEncoder.encodeInto(this.pool, pool.buf).written
      this.pool = ""
      flags |= F_POOL
    }

    let keySection: Writer | null = null
    let keysEnd = 0
    if (flags & F_KEYS) {
      keySection = new Writer(256, false)
      keysEnd = writeKeySection(keySection, keys)
    }
    // explicit ids: the decoder's nextId is the highest live id + 1 (lowest-free allocation then gives the same
    // ids as here, where the free ids above it are free too), and the free ids below it are the holes
    let trailer: Writer | null = null
    let holes = 0
    if (flags & F_IDS) {
      let end = 0
      for (let i = 0; i < 2 * this.nRuns; i += 2) { end = Math.max(end, this.runs[i]! + this.runs[i + 1]!) }
      holes = end - t.live
      trailer = new Writer(64, false)
      trailer.varint(end)
      writeIdRuns(trailer, this.runs, this.nRuns)
    }
    if (flags & F_TYPES && this.typeBytes === null) { this.typeBytes = encodeTypes(this.types) }
    if (flags & F_STRINGS && this.stringBytes === null) { this.stringBytes = encodeStrings(this.strings) }
    if (flags & F_FINGERPRINT && this.fingerprint < 0) { this.fingerprint = fingerprint(this.types, this.strings) }
    const out = assembleSnapshot({
      flags,
      fingerprint: this.fingerprint,
      epoch: this.epoch,
      typeBytes: flags & F_TYPES ? this.typeBytes : null,
      stringBytes: flags & F_STRINGS ? this.stringBytes : null,
      maxKeys: this.maxKeys,
      keys: keySection,
      body: this.body,
      trailer,
      pool,
    })
    this.body.reset(MAX_RETAINED_WRITER)
    pool.reset(MAX_RETAINED_WRITER)

    // a decoder reserves memory for the free ids a snapshot implies, up to an allowance tied to its size
    const free = Math.max(holes, keysEnd - keys.count)
    if (free > freeIdAllowance(out.length)) {
      fail("LIMIT", `Cannot encode snapshot: ${free} free ids below live ones are more than a decoder accepts for ${out.length} bytes (the schema once held far more nodes or keys than now; call reset(state))`)
    }
    return out
  }
}
