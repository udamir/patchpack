import { PairLayout, IncrementalPairs } from "./codec/pairs"
import type { PairRegistry, PairRegistryOptions, BytePairOptions, BytePairDecoder } from "./types"
import {
  NULL, UNDEF, FALSE, TRUE, STR, UINT, NEGINT, FLOAT32, FLOAT64, TYPED, ARRAY, MAP, DATE,
  BINARY, DECLARED, FIXSTR, FIXTYPED, FIXARRAY, FIXMAP, FIXNEG, FIXSTR_MASK, FIX_COUNT_MASK, KEY_HOLE,
  OP_SHIFT, OP_ADD, OP_REPLACE, OP_REMOVE, OP_ADD_KEY, OP_REPLACE_OLD, OP_REMOVE_OLD, OP_OLD_OFFSET, SAME_PARENT, INDEX_MASK,
  INDEX_ESCAPE, EPOCH_MASK, SNAPSHOT, F_KEYS, F_IDS, F_POOL, F_ADDKEYS,
  MAX_DEPTH, tokenLength, tokenId, isRefToken,
} from "./codec/tags"
import { COMPILE_AFTER } from "./limits"
import { Reader } from "./codec/reader"
import { inputBytes, checkWords } from "./codec/binary"
import { decodeUtf8 } from "./codec/utf8"
import { NodeTable, FREE, TYPED_NODE, MAP_NODE, ARRAY_NODE, ABSENT, tooDeep } from "./schema/nodes"
import { KeyTable } from "./schema/keys"
import { TypeRegistry } from "./schema/registry"
import type { TypeInfo } from "./schema/descriptor"
import { escapeKey } from "./schema/pointer"
import { compileDecode } from "./codegen"
import { optionsObject, codegenOption, stringsOption, DECODER_OPTIONS } from "./options"
import { SnapshotReader } from "./snapshot/reader"
import { define } from "./codec/properties"
import { notifyBoundChanges, recordBoundChange, writeBound } from "./replay/bound"
import type { BoundChangeListener, BoundChanges } from "./replay/bound"
import { fail, RESYNC } from "./errors"
import type { JsonPatch, DecoderOptions, CodecStats, BinaryInput } from "./types"

const OBJECT_PROTO = Object.prototype
const hasOwn = OBJECT_PROTO.hasOwnProperty

/**
 * whether an assignment cannot set `key` on a new plain object: Object.prototype has it as a read-only data property
 * or as an accessor without a setter (the descriptor's own fields are read: it is an ordinary object)
 */
const readOnly = (key: string): boolean => {
  const d = Object.getOwnPropertyDescriptor(OBJECT_PROTO, key)
  if (d === undefined) { return false }
  return hasOwn.call(d, "value") ? d.writable === false : d.set === undefined
}

/**
 * sets a map key on a new plain object: a "__proto__" key must not change the prototype (the assignment would set it:
 * this check is needed, also where `--disable-proto=delete` removed the accessor), and a key that is a read-only
 * property of Object.prototype (frozen: `--frozen-intrinsics`, SES `lockdown()`: "toString", "constructor") is defined,
 * since assigning it throws. The directive keeps the function strict in a bundle that is not (a sloppy assignment
 * would drop the key silently); nothing costs anything while nothing throws. An accessor added to Object.prototype
 * gets the key as an assignment gives it to it (checking every key for one measured +16-28% on decoding states of maps).
 * Its setter is code of the caller: what it throws propagates as it is (a nested REENTRANT too), and it may change
 * Object.prototype, so a key that Object.prototype has ends the types' plain verdicts of the call (`checked` first: a
 * call that found no type plain has none to end, and pays nothing). Whether the key was read-only is known only after
 * the assignment threw: a setter that makes its key read-only and then throws is taken for a read-only key (its error
 * is dropped, the key defined); deciding it before the assignment needs a lookup in Object.prototype per key, which
 * measured +10-19% on decoding untyped states.
 */
const setProp = function (target: Record<string, unknown>, key: string, value: unknown): void {
  "use strict"
  if (key === "__proto__") {
    define(target, key, value)
  } else {
    if (checked && key in OBJECT_PROTO) { newCall() }
    try {
      target[key] = value
    } catch (e) {
      if (!readOnly(key)) { throw e }
      define(target, key, value)
    }
  }
}

/**
 * sets a typed prop on a new plain object: a name the object inherits (the object is new and the props are distinct) is
 * defined, as an object literal of generated code defines it, so a typed object gets the same own props whether its
 * type is compiled or not, whatever Object.prototype has. "__proto__" is inherited (Object.prototype's accessor);
 * where `--disable-proto=delete` removed it, the assignment creates an own property.
 */
const setTypedProp = (target: Record<string, unknown>, key: string, value: unknown): void => {
  if (key in target) {
    define(target, key, value)
  } else {
    target[key] = value
  }
}

/**
 * Whether a type's props are not names of Object.prototype is checked once per decoder call (`TypeInfo.plainAt`).
 * During a call, Object.prototype changes only through code of the caller that the call runs: a setter on
 * Object.prototype that a map key's assignment calls (setProp moves `call` on before such an assignment, and a
 * decoding function called from that setter throws REENTRANT), or an index accessor that an array's `push` calls (not
 * covered: README; a check per item would cost every array). `call` numbers the calls that checked a type (the others
 * leave it as it is: a counter per call measured +2.5% on decoding patches).
 */
let call = 0
/** a type was found plain during the current call: the call's end moves `call` on */
let checked = false

/** ends the plain verdicts made so far: the types are checked again */
const newCall = (): void => {
  if (checked) {
    checked = false
    call++
  }
}

/**
 * whether no prop of a type is a name the new object would inherit (an assignment then makes every prop own); a
 * "__proto__" prop is one ("__proto__" in Object.prototype), except where `--disable-proto=delete` removed the accessor
 * and an assignment creates an own property
 */
const plainProps = (type: TypeInfo): boolean => {
  if (type.plainAt === call) { return true }
  const props = type.props
  for (let i = 0; i < props.length; i++) {
    if (props[i]! in OBJECT_PROTO) { return false }
  }
  type.plainAt = call
  checked = true
  return true
}

/**
 * Client side: mirrors the server's schema from a snapshot and the patches that follow, and turns messages
 * back into the state and JSON patches.
 */
export class PatchDecoder {
  private readonly reader: Reader
  private readonly nodes: NodeTable
  private readonly keys: KeyTable
  private types: readonly TypeInfo[]
  private readonly ownTypes: readonly TypeInfo[]
  private strings: readonly string[]
  private readonly ownStrings: readonly string[]
  private readonly snapshots: SnapshotReader
  private readonly codegen: boolean
  /**
   * reading a snapshot body: strings and literal keys come from the snapshot pool instead of inline, and map
   * holes are allowed
   */
  private inSnapshot: boolean
  /** literal keys in values enter the key table (patches, reset snapshots) */
  private patchKeys: boolean
  /** snapshot with explicit ids: runs, current run index, next id, ids left in the run */
  private ids: Int32Array | null
  private idRun: number
  private idNext: number
  private idLeft: number
  /** out-parameter of `slotKey`: key-table id of the key it returned (-1 = a literal not in the table) */
  private lastKeyId: number
  /** a schema change failed half-way, or no snapshot yet: patches throw until the next snapshot */
  private poisoned: boolean
  /** a snapshot was committed (POISONED errors say why) */
  private hasSession: boolean
  /** reading a value of `decodeValue`: self-contained, so its map keys are literals only */
  private inValue: boolean
  private lastParent: number
  /** session epoch whose low byte starts every patch message, -1 = none */
  private epoch: number
  /** nesting of the detached value being read */
  private depth: number
  /** a decoding call is running (re-entrancy guard) */
  private active: boolean
  private binding = false

  /** @internal shares the type registry (and its generated code) with other codecs */
  constructor (options: DecoderOptions | undefined, registry: TypeRegistry)
  // the public signature last: what ConstructorParameters gives
  constructor (options?: DecoderOptions)
  constructor (options?: DecoderOptions, registry?: TypeRegistry) {
    const o = optionsObject(options, DECODER_OPTIONS)
    this.reader = new Reader()
    this.keys = new KeyTable()
    this.nodes = new NodeTable(this.keys, false)
    const types = registry ?? TypeRegistry.from(o["types"])
    types.validate()
    this.ownTypes = types.types
    this.types = this.ownTypes
    this.ownStrings = stringsOption(o["strings"])
    this.strings = this.ownStrings
    this.snapshots = new SnapshotReader(this.reader, this.ownTypes, this.ownStrings)
    this.codegen = codegenOption(o["codegen"])
    this.inSnapshot = false
    this.patchKeys = false
    this.ids = null
    this.idRun = 0
    this.idNext = 0
    this.idLeft = 0
    this.lastKeyId = -1
    this.poisoned = true
    this.hasSession = false
    this.inValue = false
    this.lastParent = -1
    this.epoch = -1
    this.depth = 0
    this.active = false
  }

  /** the start of a decoding call: none of this decoder may be running (a setter on Object.prototype may call one) */
  private enter (what: string): void {
    if (this.active) {
      fail("REENTRANT", `Cannot decode ${what}: decodeState, decode or decodeValue of this decoder is running (called from a setter on Object.prototype)`)
    }
    this.active = true
  }

  /** the end of a call: the input is not kept (it may be a large receive buffer), and a type's check lasts one call */
  private end (r: Reader): void {
    this.active = false
    r.release()
    newCall()
  }

  /** @internal a decoding call is running on this decoder (the value functions then decode with another one) */
  public get busy (): boolean {
    return this.active
  }

  public get stats (): CodecStats {
    return { nodes: this.nodes.live, freeIds: this.nodes.heap.n, keys: this.keys.count, types: this.types.length }
  }

  // ------------------------------------------------------------------ snapshot

  /**
   * Decodes a snapshot: returns the state and replaces the schema. `T` is not checked (the state is whatever
   * the encoder sent). A snapshot that fails before its body leaves the decoder as it was.
   */
  public decodeState<T = unknown> (input: BinaryInput): T {
    if (this.nodes.refs && !this.binding) { fail("UNSUPPORTED", "Bound replicas require bindState()") }
    this.enter("state")
    const r = this.reader
    try {
      const snapshot = inputBytes(input, "state")
      r.what = "state"
      this.nodes.what = "decode state"
      return this.readState<T>(snapshot, snapshot.length)
    } finally {
      // the input is not kept after the call (it may be a large receive buffer)
      this.end(r)
    }
  }

  private readState<T> (snapshot: Uint8Array, end: number): T {
    const r = this.reader
    r.init(snapshot, 0, end)
    const h = this.snapshots.readHeader(snapshot, end)
    const keySection = h.flags & F_KEYS ? this.snapshots.readKeySection(h.maxKeys, end) : null
    const bodyStart = r.pos
    const sections = h.flags & (F_IDS | F_POOL)
    const bodyEnd = sections ? bodyStart + h.bodyLength : end
    const poolStart = sections === (F_IDS | F_POOL) ? bodyEnd + h.trailerLength : h.flags & F_IDS ? end : bodyEnd
    if (bodyEnd > end || poolStart > end) { r.malformed() }
    const trailer = h.flags & F_IDS ? this.snapshots.readIdTrailer(snapshot, bodyEnd, poolStart, bodyEnd - bodyStart, end) : null

    // commit: from here on a failure leaves a half-built schema (and a key table that values must not use)
    this.poisoned = true
    this.hasSession = true
    const t = this.nodes
    const keys = this.keys
    t.clear()
    this.types = h.types
    this.strings = h.strings
    this.epoch = h.epoch
    keys.max = h.maxKeys
    if (keySection !== null) {
      for (let i = 0; i < keySection.ids.length; i++) { keys.set(keySection.ids[i]!, keySection.strings[i]!) }
      keys.nextId = keySection.end
    }
    if (trailer !== null) {
      // nextId first: the ids of the body are below it, so the next clear() reaches them if the body fails
      t.reserve(trailer.nextId)
      t.nextId = trailer.nextId
      this.ids = trailer.runs
      this.idRun = 0
      this.idLeft = 0
    }
    let state: unknown
    try {
      r.init(snapshot, bodyStart, bodyEnd)
      if (h.flags & F_POOL) { r.pool = decodeUtf8(snapshot, poolStart, end) }
      this.inSnapshot = true
      this.patchKeys = (h.flags & F_ADDKEYS) !== 0
      state = this.readValue(-1, 0)
      if (r.pos !== bodyEnd) { this.trailing(bodyEnd - r.pos) }
      if (r.poolPos !== r.pool.length) { r.malformed() }
      if (trailer !== null) {
        if (this.idLeft !== 0 || this.idRun !== trailer.runs.length / 2) { r.malformed() }
        t.rebuildFree()
      }
      if (!keys.rebuildFree()) { r.malformed() }
    } finally {
      this.inSnapshot = false
      this.ids = null
      r.pool = ""
    }
    this.poisoned = false
    return state as T
  }

  // ------------------------------------------------------------------ patches

  /**
   * Install a snapshot and bind its containers for direct in-place replay.
   * Treat the returned live document as read-only outside this decoder.
   * A header failure preserves a healthy binding. A failed body requires a new snapshot.
   */
  public bindState<T = unknown> (message: BinaryInput): T {
    if (this.active) { this.enter("state") }
    const old = this.nodes.refs
    this.nodes.refs = []
    this.binding = true
    try { return this.decodeState<T>(message) }
    catch (error) {
      this.nodes.refs = this.poisoned ? null : old
      throw error
    } finally { this.binding = false }
  }

  /**
   * Replay a frame into the bound document without allocating JSON patches.
   * A partially applied frame poisons this session. Discard its replica on failure
   * and use bindState() to install the next snapshot before consuming more frames.
   * An optional listener receives each changed container and key in wire order,
   * after the complete frame succeeds. It observes the final state of the frame.
   * Listener errors are rethrown after dispatch without invalidating the replica.
   */
  public applyBound (message: BinaryInput, onChange?: BoundChangeListener): void {
    this.enter("patch")
    const r = this.reader
    try {
      if (!this.nodes.refs) { fail("POISONED", "Call bindState() before applyBound()") }
      this.begin(message)
      if (!onChange) {
        while (r.pos < r.end) { this.op(true) }
        this.poisoned = false
        return
      }
      const changes: BoundChanges = { targets: [], keys: [] }
      while (r.pos < r.end) { this.op(true, changes) }
      this.poisoned = false
      notifyBoundChanges(changes, onChange)
    } finally {
      this.end(r)
    }
  }

  /** @experimental Incremental registrations follow live objects across array shifts. */
  public createBytePairs (options: PairRegistryOptions): BytePairDecoder & PairRegistry {
    if (this.nodes.refs) { fail("UNSUPPORTED", "Bound replicas require applyBound()") }
    this.enter("prepare byte pairs")
    try {
      if (this.poisoned) { fail("POISONED", "Decode a snapshot before preparing byte pairs") }
      const layout = new IncrementalPairs(this.nodes, this.types, options)
      return layout.attach(this.pairCodec(layout), () => {
        if (this.active) { this.enter("register byte pairs") }
        if (this.poisoned) { fail("POISONED", "Decode a snapshot before registering byte pairs") }
      })
    } finally { this.active = false }
  }

  /** Decode ordered byte pairs into caller-owned storage without applying them. */
  public prepareBytePairs (options: BytePairOptions): BytePairDecoder {
    if (this.nodes.refs) { fail("UNSUPPORTED", "Bound replicas require applyBound()") }
    this.enter("prepare byte pairs")
    let layout: PairLayout
    try {
      if (this.poisoned) { fail("POISONED", "Decode a snapshot before preparing byte pairs") }
      layout = new PairLayout(this.nodes, this.types, options)
    } finally { this.active = false }
    return this.pairCodec(layout)
  }

  private pairCodec (layout: PairLayout): BytePairDecoder {
    let prefixValue: number | undefined
    return {
      get prefixValue () { return prefixValue },
      decodeInto: (message, destination) => {
        this.enter("byte pairs")
        const r = this.reader
        try {
          layout.check(this.nodes)
          this.begin(message)
          checkWords(destination, r.buf)
          const prefix = layout.readPrefix(r)
          const count = layout.read(r, destination)
          prefixValue = prefix
          return count
        } finally { this.end(r) }
      },
    }
  }

  /** decodes a patch message (zero or more ops) and applies it to the schema */
  public decode (message: BinaryInput): JsonPatch[] {
    if (this.nodes.refs) { fail("UNSUPPORTED", "Bound replicas require applyBound()") }
    this.enter("patch")
    const r = this.reader
    try {
      this.begin(message)
      const out: JsonPatch[] = []
      while (r.pos < r.end) {
        this.decodeIntegers(out)
        if (r.pos < r.end) { out.push(this.op()) }
      }
      this.poisoned = false
      return out
    } finally {
      this.end(r)
    }
  }

  /** @internal decodes a message of exactly one op */
  public decodeOne (message: BinaryInput): JsonPatch {
    if (this.nodes.refs) { fail("UNSUPPORTED", "Bound replicas require applyBound()") }
    this.enter("patch")
    const r = this.reader
    try {
      this.begin(message)
      const patch = this.op()
      if (r.pos !== r.end) { this.trailing(r.end - r.pos) }
      this.poisoned = false
      return patch
    } finally {
      this.end(r)
    }
  }

  private begin (input: BinaryInput): void {
    const message = inputBytes(input, "patch")
    if (this.poisoned) {
      fail("POISONED", this.hasSession
        ? `Cannot decode patch: an earlier error left the schema half-updated (${RESYNC})`
        : "Cannot decode patch: no session (decode a snapshot first)")
    }
    const r = this.reader
    r.init(message, 0, message.length)
    r.what = "patch"
    this.nodes.what = "decode patch"
    this.patchKeys = true
    this.lastParent = -1
    if (this.epoch >= 0 && r.u8() !== (this.epoch & EPOCH_MASK)) {
      if (message[0] === SNAPSHOT) { this.isSnapshot() }
      fail("OUT_OF_SYNC", `Cannot decode patch: the message is from another session (${RESYNC})`)
    }
  }

  private isSnapshot (): never {
    return fail("MALFORMED", "Cannot decode patch: the message is a snapshot (decode it with decodeState)")
  }

  private trailing (n: number): never {
    return fail("MALFORMED", `Cannot decode ${this.reader.what}: ${n} trailing ${n === 1 ? "byte" : "bytes"}`)
  }

  // Consume a run of scalar replacements. On a structural edit, wider value
  // or malformed input, resume at the tag with the ordinary parser.
  private decodeIntegers (out: JsonPatch[]): void {
    const r = this.reader
    const t = this.nodes
    const b = r.buf
    while (r.pos < r.end) {
      let p = r.pos
      const tag = b[p++]!
      const pos = tag & INDEX_MASK
      if (tag >> OP_SHIFT !== OP_REPLACE || pos === INDEX_ESCAPE) { return }
      let id = this.lastParent
      if (!(tag & SAME_PARENT)) {
        id = b[p++]!
        if (id >= 128) {
          const hi = b[p++]!
          if (!(hi > 0 && hi < 128)) { return }
          id = (id & 127) | hi << 7
        }
      }
      if (t.kind[id] !== TYPED_NODE || pos >= t.size[id]! || t.kid(id, pos) !== -1) { return }
      let value = b[p++]!
      if (value === UINT && b[p]! >= 128 && b[p + 1] === 1) {
        value = b[p]!
        p += 2
      } else if (!(value < 128)) { return }
      const path = this.pathOf(id) + "/" + this.types[t.type[id]!]!.esc[pos]!
      this.poisoned = true
      out.push({ op: "replace", path, value })
      this.lastParent = id
      r.pos = p
    }
  }

  private op (): JsonPatch
  private op (bound: true, changes?: BoundChanges): void
  private op (bound = false, changes?: BoundChanges): JsonPatch | void {
    const r = this.reader
    const t = this.nodes
    const b = r.u8()
    const code = b >> OP_SHIFT
    if (code > OP_REMOVE_OLD) {
      if (b === SNAPSHOT) { this.isSnapshot() }
      r.malformed()
    }
    let parent: number
    if (b & SAME_PARENT) {
      parent = this.lastParent
      if (parent < 0) { r.malformed() }
    } else {
      parent = r.varint()
      this.lastParent = parent
    }
    if (parent < 0 || parent >= t.nextId || t.kind[parent] === FREE) {
      fail("OUT_OF_SYNC", `Cannot decode patch: unknown node ${parent} (${RESYNC})`)
    }
    let pos = b & INDEX_MASK
    if (pos === INDEX_ESCAPE) { pos += r.varint() }
    const kind = t.kind[parent]
    if (code === OP_ADD_KEY) {
      if (pos !== 0) { r.malformed() }
      if (kind !== MAP_NODE) { this.missing(parent) }
      const token = r.varint()
      if (token === KEY_HOLE) { r.malformed() }
      this.poisoned = true
      const key = this.slotKey(token)
      const slot = t.mapAppend(parent, key, this.lastKeyId)
      const path = bound ? "" : this.pathOf(parent) + "/" + escapeKey(key)
      const value = this.readValue(parent, slot)
      if (value === undefined) { t.setKid(parent, slot, ABSENT) }
      if (bound) {
        writeBound(t.refs![parent]!, key, OP_ADD, value, changes)
        return
      }
      return { op: "add", path, value }
    }
    const base = code > OP_REMOVE ? code - OP_OLD_OFFSET : code
    // a valid op of the encoder whose target does not exist here: this client missed a message
    const ok = kind === ARRAY_NODE ? pos < t.size[parent]! || pos === t.size[parent] && base === OP_ADD
      : (kind === TYPED_NODE ? pos < t.size[parent]! : t.hasSlot(parent, pos)) && (base === OP_ADD || t.kid(parent, pos) !== ABSENT)
    if (!ok) { this.missing(parent) }
    if (bound && code === OP_REPLACE && kind === TYPED_NODE && t.kid(parent, pos) === -1) {
      const tag = r.buf[r.pos]
      // A missing value belongs to the slow path, which marks the session before reporting a malformed read.
      if (tag !== undefined && (tag < FIXTYPED || tag >= FIXNEG || tag === NULL || tag === FALSE || tag === TRUE ||
        tag === FLOAT32 || tag === FLOAT64 || tag === UINT || tag === NEGINT || tag === STR || tag === DECLARED)) {
        this.poisoned = true
        const target = t.refs![parent] as Record<string, unknown>
        const key = this.types[t.type[parent]!]!.props[pos]!
        target[key] = this.readValue(parent, pos)
        recordBoundChange(changes, target, key)
        return
      }
    }
    const key = !bound ? "" : kind === ARRAY_NODE ? pos : kind === MAP_NODE
      ? t.mapOf(parent).keys[pos]! : this.types[t.type[parent]!]!.props[pos]!
    const path = bound ? "" : this.pathOf(parent) + "/" + t.segment(this.types, parent, pos)
    this.poisoned = true
    if (base === OP_REMOVE) {
      t.clearKid(parent, pos)
      if (kind === ARRAY_NODE) {
        t.arrayRemove(parent, pos)
      } else if (kind === MAP_NODE) {
        t.mapRemove(parent, pos)
      } else {
        t.setKid(parent, pos, ABSENT)
      }
      if (bound) {
        if (code === OP_REMOVE_OLD) { this.oldValue() }
        writeBound(t.refs![parent]!, key, OP_REMOVE, undefined, changes)
        return
      }
      if (code === OP_REMOVE_OLD) { return { op: "remove", path, oldValue: this.oldValue() } }
      return { op: "remove", path }
    }
    if (kind === ARRAY_NODE && base === OP_ADD) {
      t.arrayInsert(parent, pos)
    } else {
      t.clearKid(parent, pos)
    }
    const value = this.readValue(parent, pos)
    if (value === undefined && kind !== ARRAY_NODE) { t.setKid(parent, pos, ABSENT) }
    if (bound) {
      if (code === OP_REPLACE_OLD) { this.oldValue() }
      writeBound(t.refs![parent]!, key, base, value, changes)
      return
    }
    if (code === OP_REPLACE_OLD) { return { op: "replace", path, value, oldValue: this.oldValue() } }
    return base === OP_ADD ? { op: "add", path, value } : { op: "replace", path, value }
  }

  /** the target of a valid op does not exist in this schema */
  private missing (parent: number): never {
    return fail("OUT_OF_SYNC", `Cannot decode patch: the target in node ${parent} does not exist (${RESYNC})`)
  }

  /** the JSON pointer of a node: cached (the common case inline here), else rebuilt by the node table */
  private pathOf (id: number): string {
    const t = this.nodes
    if (id === t.root) { return "" }
    const cached = t.paths[id] as string | null
    if (cached !== null && (t.pathAt[id] === t.clock || t.pathValid(id))) { return cached }
    return t.computePath(this.types, id)
  }

  private oldValue (): unknown {
    this.depth = 0
    return this.readDetached()
  }

  // ------------------------------------------------------------------ values in node mode

  private newId (): number {
    if (this.ids === null) { return this.nodes.nextFree() }
    if (this.idLeft === 0) {
      if (this.idRun * 2 >= this.ids.length) { this.reader.malformed() }
      this.idNext = this.ids[2 * this.idRun]!
      this.idLeft = this.ids[2 * this.idRun + 1]!
      this.idRun++
    }
    this.idLeft--
    const id = this.idNext++
    if (this.nodes.kind[id] !== FREE) { this.reader.malformed() }
    return id
  }

  /** @internal reads a value and creates its nodes under parent/pos */
  public readValue (parent: number, pos: number): unknown {
    const r = this.reader
    if (r.pos >= r.end) { r.malformed() }
    const b = r.buf[r.pos++]!
    if (b < FIXSTR) { return b }
    if (b < FIXTYPED) { return this.inSnapshot ? r.pooled(b & FIXSTR_MASK) : r.units(b & FIXSTR_MASK) }
    if (b < FIXARRAY) { return this.typed(b & FIX_COUNT_MASK, parent, pos) }
    if (b < NULL) { return this.array(b & FIX_COUNT_MASK, parent, pos) }
    if (b >= FIXNEG) { return b - 256 }
    if (b >= FIXMAP) { return this.map(b & FIX_COUNT_MASK, parent, pos) }
    switch (b) {
      case TYPED: return this.typed(r.varint(), parent, pos)
      case ARRAY: return this.array(r.varint(), parent, pos)
      case MAP: return this.map(r.varint(), parent, pos)
      default: return this.scalar(b)
    }
  }

  /** values with tags 0xC0-0xCF that are not containers */
  private scalar (b: number): unknown {
    const r = this.reader
    switch (b) {
      case NULL: return null
      case UNDEF: return undefined
      case FALSE: return false
      case TRUE: return true
      case STR: {
        const n = r.varint()
        return this.inSnapshot ? r.pooled(n) : r.bytesStr(n)
      }
      case UINT: return r.varint()
      case NEGINT: return -r.varint() - 1
      case FLOAT32: return r.float32()
      case FLOAT64: return r.float64()
      case DATE: return new Date(r.float64())
      case BINARY: return r.binary()
      case DECLARED: {
        const i = r.varint()
        if (i >= this.strings.length) {
          fail("OUT_OF_SYNC", `Cannot decode ${r.what}: unknown declared string ${i} (create the decoder with the encoder's strings)`)
        }
        return this.strings[i]
      }
      default: return r.malformed()
    }
  }

  private type (ti: number): TypeInfo {
    const type = this.types[ti]
    if (type === undefined) {
      fail("OUT_OF_SYNC", `Cannot decode ${this.reader.what}: unknown type ${ti} (create the decoder with the encoder's types)`)
    }
    return type
  }

  private typed (ti: number, parent: number, pos: number): unknown {
    const type = this.type(ti)
    const props = type.props
    this.reader.need(props.length)
    const t = this.nodes
    const id = this.newId()
    t.init(id, TYPED_NODE, ti, props.length, parent, pos)
    if (this.codegen) {
      const f = type.decode
      if (f !== null) {
        const value = f(this, id)
        if (t.refs) { t.refs[id] = value as object }
        return value
      }
      if (++type.uses >= COMPILE_AFTER && !type.interpreted) { type.decode = compileDecode(type) }
    }
    // the verdict is read at every assignment: a setter that a map key in an earlier prop calls may end it
    plainProps(type)
    const o: Record<string, unknown> = {}
    for (let i = 0; i < props.length; i++) {
      const x = this.readValue(id, i)
      if (x === undefined) {
        t.setKid(id, i, ABSENT)
      } else if (type.plainAt === call) {
        o[props[i]!] = x
      } else {
        setTypedProp(o, props[i]!, x)
      }
    }
    if (t.refs) { t.refs[id] = o }
    return o
  }

  /** @internal generated code: whether assignments make the props of the node's type own */
  public plain (id: number): boolean {
    return plainProps(this.types[this.nodes.type[id]!]!)
  }

  /** @internal generated code: marks an absent typed prop */
  public absent (id: number, pos: number): void {
    this.nodes.setKid(id, pos, ABSENT)
  }

  /**
   * @internal generated code: an object with absent props whose type has a prop named like a property of
   * Object.prototype (`plain` is false), from the values of its props in type order
   */
  public partial (id: number, values: unknown[]): object {
    const props = this.types[this.nodes.type[id]!]!.props
    const o: Record<string, unknown> = {}
    for (let i = 0; i < props.length; i++) {
      const x = values[i]
      if (x === undefined) {
        this.nodes.setKid(id, i, ABSENT)
      } else {
        setTypedProp(o, props[i]!, x)
      }
    }
    return o
  }

  private array (n: number, parent: number, pos: number): unknown[] {
    this.reader.need(n)
    const id = this.newId()
    this.nodes.init(id, ARRAY_NODE, 0, n, parent, pos)
    const a: unknown[] = []
    for (let i = 0; i < n; i++) { a.push(this.readValue(id, i)) }
    if (this.nodes.refs) { this.nodes.refs[id] = a }
    return a
  }

  private map (n: number, parent: number, pos: number): unknown {
    const r = this.reader
    r.need(n)
    const t = this.nodes
    const id = this.newId()
    t.init(id, MAP_NODE, 0, 0, parent, pos)
    const o: Record<string, unknown> = {}
    for (let s = 0; s < n; s++) {
      const token = r.varint()
      if (token === KEY_HOLE) {
        if (!this.inSnapshot) { r.malformed() }
        t.mapHole(id)
        continue
      }
      const key = this.slotKey(token)
      const slot = t.mapAppend(id, key, this.lastKeyId)
      const x = this.readValue(id, slot)
      if (x !== undefined) {
        setProp(o, key, x)
      } else {
        t.setKid(id, slot, ABSENT)
      }
    }
    if (t.refs) { t.refs[id] = o }
    return o
  }

  /**
   * Key of a new slot: a table ref (acquired) or a literal that enters the table in patch values and reset
   * snapshots. Sets `lastKeyId` to the key's table id, or -1.
   */
  private slotKey (token: number): string {
    const keys = this.keys
    if (isRefToken(token)) {
      const id = this.tableKey(token)
      keys.refs[id]!++
      this.lastKeyId = id
      return keys.str[id]!
    }
    const key = this.literal(token)
    this.lastKeyId = this.patchKeys && keys.accepts(key) ? keys.add(key) : -1
    return key
  }

  /**
   * the id of a key-table token (odd), which must be a live entry: in a snapshot the entries come with it, in a
   * patch or value the session's table lacks it (a missed message)
   */
  private tableKey (token: number): number {
    const id = tokenId(token)
    if (!this.keys.live(id)) {
      if (this.inSnapshot) { this.reader.malformed() }
      fail("OUT_OF_SYNC", `Cannot decode ${this.reader.what}: unknown key ${id} (${RESYNC})`)
    }
    return id
  }

  private literal (token: number): string {
    const n = tokenLength(token)
    return this.inSnapshot ? this.reader.pooled(n) : this.reader.bytesStr(n)
  }

  // ------------------------------------------------------------------ detached values (oldValue, decodeValue)

  private readDetached (): unknown {
    const r = this.reader
    if (r.pos >= r.end) { r.malformed() }
    const b = r.buf[r.pos++]!
    if (b < FIXSTR) { return b }
    if (b < FIXTYPED) { return r.units(b & FIXSTR_MASK) }
    if (b < FIXARRAY) { return this.detachedTyped(b & FIX_COUNT_MASK) }
    if (b < NULL) { return this.detachedArray(b & FIX_COUNT_MASK) }
    if (b >= FIXNEG) { return b - 256 }
    if (b >= FIXMAP) { return this.detachedMap(b & FIX_COUNT_MASK) }
    switch (b) {
      case TYPED: return this.detachedTyped(r.varint())
      case ARRAY: return this.detachedArray(r.varint())
      case MAP: return this.detachedMap(r.varint())
      default: return this.scalar(b)
    }
  }

  private enterDetached (): void {
    if (++this.depth > MAX_DEPTH) { tooDeep("decode " + this.reader.what) }
  }

  private detachedTyped (ti: number): unknown {
    const type = this.type(ti)
    const props = type.props
    this.reader.need(props.length)
    this.enterDetached()
    // the verdict is read at every assignment, as in `typed`
    plainProps(type)
    const o: Record<string, unknown> = {}
    for (let i = 0; i < props.length; i++) {
      const x = this.readDetached()
      if (x === undefined) { continue }
      if (type.plainAt === call) {
        o[props[i]!] = x
      } else {
        setTypedProp(o, props[i]!, x)
      }
    }
    this.depth--
    return o
  }

  private detachedArray (n: number): unknown[] {
    this.reader.need(n)
    this.enterDetached()
    const a: unknown[] = []
    for (let i = 0; i < n; i++) { a.push(this.readDetached()) }
    this.depth--
    return a
  }

  private detachedMap (n: number): unknown {
    const r = this.reader
    r.need(n)
    this.enterDetached()
    const keys = this.keys
    const o: Record<string, unknown> = {}
    for (let s = 0; s < n; s++) {
      const token = r.varint()
      let key: string
      if (isRefToken(token)) {
        if (this.inValue) { r.malformed() }
        key = keys.str[this.tableKey(token)]!
      } else {
        if (token === KEY_HOLE) { r.malformed() }
        key = r.bytesStr(tokenLength(token))
      }
      const x = this.readDetached()
      if (x !== undefined) { setProp(o, key, x) }
    }
    this.depth--
    return o
  }

  /**
   * decodes a value written by `encodeValue`; `T` is not checked. A value is self-contained: it is read with this
   * decoder's declared types and strings, whatever its session.
   */
  public decodeValue<T = unknown> (input: BinaryInput): T {
    this.enter("value")
    const r = this.reader
    const types = this.types
    const strings = this.strings
    try {
      const bytes = inputBytes(input, "value")
      const end = bytes.length
      r.init(bytes, 0, end)
      r.what = "value"
      this.depth = 0
      this.types = this.ownTypes
      this.strings = this.ownStrings
      this.inValue = true
      const v = this.readDetached()
      if (r.pos !== end) { this.trailing(end - r.pos) }
      return v as T
    } finally {
      this.types = types
      this.strings = strings
      this.inValue = false
      this.end(r)
    }
  }
}
