import { fail } from "../errors"
import { resolvePath } from "../path"
import { TYPED_NODE, type NodeTable } from "../schema/nodes"
import type { TypeInfo } from "../schema/descriptor"
import type { BytePairOptions, PairRegistryOptions, PairRegistry } from "../types"
import type { Reader } from "./reader"
import { INDEX_ESCAPE, OP_REPLACE, OP_SHIFT, SAME_PARENT, UINT } from "./tags"
import { varintSize } from "./writer"

const EMPTY = 0xffffffff
const REPLACE = OP_REPLACE << OP_SHIFT
const invalid = (): never => fail("INVALID_OPTION", "Byte pairs require distinct, present typed scalar fields in the first 15 slots")
const mismatch = (): never => fail("OUT_OF_SYNC", "Frame does not match the prepared byte pairs")

/** @internal A mapping between application indices and live session node IDs. */
export class PairLayout {
  readonly revision: number
  ids: Uint32Array
  indices: Uint32Array
  first: number
  second: number
  readonly prefixId: number
  readonly prefixTag: number
  readonly stride: number

  constructor (nodes: NodeTable, types: readonly TypeInfo[], options: BytePairOptions, incremental = false) {
    this.revision = nodes.revision
    if (!options) { invalid() }
    const { paths, fields, prefix } = options
    if (!Array.isArray(paths) || (!incremental && !paths.length) || paths.length > 65536 || !Array.isArray(fields) ||
      fields.length !== 2 || fields[0] === fields[1] || nodes.root < 0) { invalid() }
    const ids = this.ids = new Uint32Array(paths.length)
    // Zero denotes a node outside this layout. Store index + 1 to include index zero.
    const indices = this.indices = new Uint32Array(incremental ? 0 : nodes.nextId)
    const r = { parent: -1, pos: 0, key: "" }
    this.first = -1
    this.second = -1
    let highest = 0
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i]
      const id = this.resolve(nodes, types, path, fields)
      ids[i] = id
      indices[id] = i + 1
      highest = Math.max(highest, id)
    }
    this.stride = incremental ? 13 : 8 + varintSize(highest)
    if (prefix !== undefined) {
      if (typeof prefix !== "string") { invalid() }
      resolvePath(nodes, types, prefix, false, r)
      if (nodes.kind[r.parent] !== TYPED_NODE || nodes.kid(r.parent, r.pos) !== -1 || r.pos >= INDEX_ESCAPE) { invalid() }
      this.prefixId = r.parent
      this.prefixTag = REPLACE | r.pos
    } else {
      this.prefixId = -1
      this.prefixTag = 0
    }
  }

  protected resolve (nodes: NodeTable, types: readonly TypeInfo[], path: string, fields: readonly [string, string]): number {
    const r = { parent: -1, pos: 0, key: "" }
    if (typeof path !== "string") { invalid() }
    let id = nodes.root
    if (path !== "") {
      resolvePath(nodes, types, path, false, r)
      id = nodes.kid(r.parent, r.pos)
    }
    if (nodes.kind[id] !== TYPED_NODE || this.indices[id]) { invalid() }
    const props = types[nodes.type[id]!]!.propIndex
    const x = props.get(fields[0]) ?? -1
    const y = props.get(fields[1]) ?? -1
    if (x < 0 || y < 0 || x >= INDEX_ESCAPE || y >= INDEX_ESCAPE ||
      nodes.kid(id, x) !== -1 || nodes.kid(id, y) !== -1 ||
      this.first >= 0 && (this.first !== (REPLACE | x) || this.second !== (REPLACE | SAME_PARENT | y))) { invalid() }
    this.first = REPLACE | x
    this.second = REPLACE | SAME_PARENT | y
    return id
  }

  check (nodes: NodeTable): void {
    if (this.revision !== nodes.revision) { fail("BAD_PATH", "Stale byte pair layout. Prepare it again after changing the schema") }
  }

  capacity (count: number, epoch: number): number {
    if (!Number.isSafeInteger(count) || count < 0 || count > 0xffffffff) { fail("LIMIT", "Invalid byte pair count") }
    return count * this.stride + (epoch < 0 ? 0 : 1) + (this.prefixId < 0 ? 0 : 6 + varintSize(this.prefixId))
  }

  write (words: Uint32Array, dst: Uint8Array, p: number, epoch: number, prefix?: number): number {
    if (epoch >= 0) { dst[p++] = epoch }
    const ids = this.ids
    let last = this.prefixId
    if (last >= 0) {
      if (prefix === undefined || (prefix >>> 0) !== prefix || prefix >= 0x10000000) {
        fail("UNSUPPORTED", "Expected an unsigned byte pair prefix below 2^28")
      }
      dst[p++] = this.prefixTag
      p = putVarint(dst, p, last)
      if (prefix >= 128) { dst[p++] = UINT }
      p = putVarint(dst, p, prefix)
    } else if (prefix !== undefined) { fail("INVALID_OPTION", "No prefix field was prepared") }
    const first = this.first
    const second = this.second
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!
      const id = ids[word & 65535]
      if (id === undefined || id === EMPTY) { fail("BAD_PATH", "Unknown byte pair index") }
      if (id === last) { dst[p++] = first | SAME_PARENT }
      else {
        dst[p++] = first
        if (id < 128) { dst[p++] = id }
        else if (id < 16384) { dst[p++] = id | 128; dst[p++] = id >> 7 }
        else { p = putVarint(dst, p, id) }
        last = id
      }
      const x = word >>> 16 & 255
      const y = word >>> 24
      if (x < 128) { dst[p++] = x }
      else { dst[p++] = UINT; dst[p++] = x; dst[p++] = 1 }
      dst[p++] = second
      if (y < 128) { dst[p++] = y }
      else { dst[p++] = UINT; dst[p++] = y; dst[p++] = 1 }
    }
    return p
  }

  readPrefix (r: Reader): number | undefined {
    if (this.prefixId < 0) { return undefined }
    if (r.u8() !== this.prefixTag || r.varint() !== this.prefixId) { mismatch() }
    const tag = r.u8()
    if (tag < 128) { return tag }
    if (tag !== UINT) { mismatch() }
    const n = r.varint()
    if (n >= 0x10000000) { mismatch() }
    return n
  }

  read (r: Reader, dst: Uint32Array): number {
    const src = r.buf
    let p = r.pos
    let id = this.prefixId
    let count = 0
    const end = r.end
    const indices = this.indices
    const first = this.first
    const second = this.second
    const capacity = dst.length
    while (p < end && count < capacity) {
      const op = src[p++]!
      if (op === first) {
        id = src[p++]!
        if (id >= 128) {
          const hi = src[p++]!
          if (hi > 0 && hi < 128) { id = (id & 127) | hi << 7 }
          else { r.pos = p - 2; id = r.varint(); p = r.pos }
        }
      } else if (op !== (first | SAME_PARENT)) { mismatch() }
      const index = indices[id]!
      if (!index) { mismatch() }
      let x = src[p++]!
      if (x >= 128) {
        if (x !== UINT || src[p]! < 128 || src[p + 1] !== 1) { mismatch() }
        x = src[p]!
        p += 2
      }
      if (src[p++] !== second) { mismatch() }
      let y = src[p++]!
      if (y >= 128) {
        if (y !== UINT || src[p]! < 128 || src[p + 1] !== 1) { mismatch() }
        y = src[p]!
        p += 2
      }

      dst[count++] = (index - 1) | x << 16 | y << 24
    }
    if (p > end) { r.malformed() }
    if (p < end) { fail("LIMIT", "Byte pair destination is too small") }
    return count
  }
}

const putVarint = (dst: Uint8Array, p: number, n: number): number => {
  while (n >= 128) { dst[p++] = n | 128; n >>>= 7 }
  dst[p++] = n
  return p
}

/** @internal Experimental layout. Notifications keep checks out of the record loop. */
export class IncrementalPairs extends PairLayout {
  private readonly fields: readonly [string, string]
  private readonly watchers: Set<(id: number, slot: number) => void>

  constructor (private readonly nodes: NodeTable, private readonly types: readonly TypeInfo[], options: PairRegistryOptions) {
    const config = { ...options, paths: [] }
    super(nodes, types, config, true)
    this.fields = [config.fields[0], config.fields[1]]
    this.watchers = nodes.observers ??= new Set()
    this.watchers.add(this.invalidate)
  }

  override check (): void {
    if (!this.watchers.has(this.invalidate)) { fail("BAD_PATH", "Stale or disposed byte pair registry") }
  }

  private readonly invalidate = (id: number, slot: number): void => {
    if (id === this.prefixId && (slot === -1 || slot === (this.prefixTag & INDEX_ESCAPE))) {
      this.watchers.delete(this.invalidate)
      return
    }
    const entry = this.indices[id]
    if (entry && (slot === -1 || slot === (this.first & INDEX_ESCAPE) || slot === (this.second & INDEX_ESCAPE))) {
      this.indices[id] = 0
      this.ids[entry - 1] = EMPTY
    }
  }

  private validate (index: number): void {
    this.check()
    if (!Number.isInteger(index) || index < 0 || index > 65535) { fail("LIMIT", "Invalid byte pair index") }
  }

  attach<T extends object> (codec: T, ready: () => void): T & PairRegistry {
    return Object.assign(codec, {
      register: (index: number, path: string) => {
        ready()
        this.validate(index)
        if (index < this.ids.length && this.ids[index] !== EMPTY) { fail("BAD_PATH", "Byte pair index already registered") }
        const id = this.resolve(this.nodes, this.types, path, this.fields)
        if (index >= this.ids.length) {
          const next = new Uint32Array(Math.max(16, index + 1, Math.min(65536, this.ids.length * 2))).fill(EMPTY)
          next.set(this.ids)
          this.ids = next
        }
        if (id >= this.indices.length) {
          const next = new Uint32Array(Math.max(16, id + 1, this.indices.length * 2))
          next.set(this.indices)
          this.indices = next
        }
        this.ids[index] = id
        this.indices[id] = index + 1
      },
      unregister: (index: number) => {
        ready()
        this.validate(index)
        const id = this.ids[index]
        if (id !== undefined && id !== EMPTY) { this.indices[id] = 0; this.ids[index] = EMPTY }
      },
      dispose: () => { this.watchers.delete(this.invalidate) },
    })
  }
}
