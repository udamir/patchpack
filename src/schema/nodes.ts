import { IdHeap } from "./heap"
import { escapeKey } from "./pointer"
import type { PatchLocation } from "../types"
import type { KeyTable } from "./keys"
import type { TypeInfo } from "./descriptor"
import { SCAN_SLOTS } from "../limits"
import { MAX_DEPTH, COMPACT_MIN_HOLES } from "../codec/tags"
import { fail } from "../errors"

/** @internal (exported for tests) largest value of the shift clock (an Int32 column holds it) */
export const MAX_CLOCK = 0x7fffffff

export const FREE = 0
export const TYPED_NODE = 1
export const MAP_NODE = 2
export const ARRAY_NODE = 3

/**
 * kid of a typed prop or map slot whose value is undefined: it is absent (as in JSON); replace and remove need a
 * present one
 */
export const ABSENT = -2

/** @internal `what`: "encode value", "decode state", ... */
export const tooDeep = (what: string): never =>
  fail("LIMIT", `Cannot ${what}: nested deeper than ${MAX_DEPTH} levels`)

/**
 * Map slots: new keys are appended (insertion order is kept), a remove leaves a hole, and both sides compact
 * by the same rule. Slot numbers go on the wire, so the client never looks keys up.
 */
class MapInfo {
  /** slot → key, undefined for a hole */
  public keys: Array<string | undefined>
  /** slot → key-table id, -1 if the key is not in the table */
  public keyIds: number[]
  public holes: number
  /** server only, created past SCAN_SLOTS slots */
  public slotOf: Map<string, number> | null

  constructor () {
    this.keys = []
    this.keyIds = []
    this.holes = 0
    this.slotOf = null
  }
}

/** the slots of every map without slots (never changed): a map's MapInfo is created by its first slot */
const NO_SLOTS = new MapInfo()

/**
 * @internal
 * Node table as typed-array columns: a node is an integer id. New nodes take the lowest free id (min-heap), in
 * pre-order of the value that creates them, so server and client compute the same ids; a late-join snapshot
 * carries the ids explicitly. Leaf objects (Date, binary) are not nodes.
 */
export class NodeTable {
  /** Invalidate compiled scalar addresses after a reset, subtree edit, absence or array shift. */
  public revision = 0
  // Only experimental incremental layouts subscribe. Reset drops the whole session.
  public observers?: Set<(id: number, slot: number) => void>
  public kind: Uint8Array
  public type: Uint16Array
  public parent: Int32Array
  /** position in the parent: prop index / map slot / array index */
  public pos: Int32Array
  /** array length; prop count for typed nodes */
  public size: Int32Array
  /** nesting level (the root is 0) */
  public depth: Uint16Array
  /** child id per position, -1 = primitive, ABSENT = absent prop or map value; created when first needed */
  public kids: Array<number[] | null>
  public maps: Array<MapInfo | null>
  /** Live container locations also serve as lifetime tokens for prepared handles. */
  public identities: Array<PatchLocation | undefined> | null = null
  /**
   * Client path cache: a node's JSON pointer, computed at `pathAt` (a `clock` value). A path changes only when an
   * array on it shifts positions (a middle insert or remove; map and typed segments are fixed), so a cached path is
   * valid while no array ancestor has shifted since. `pathElem` is the node on the path (the node itself or an
   * ancestor) whose parent is the nearest array ancestor (-1: none), and `suffix` the fixed part of the path below
   * that array's index: a path is rebuilt from the array's path, the element's index and the suffix, so a rebuild
   * costs the number of arrays on the path, not its depth. The encoder has no path cache (`paths` and `suffix` stay
   * empty).
   */
  public refs: Array<object | undefined> | null = null
  public paths: Array<string | null>
  public suffix: Array<string | null>
  public pathAt: Int32Array
  public pathElem: Int32Array
  /** of an array: the clock of its last shift */
  public shiftedAt: Int32Array
  /** counts array shifts; it runs on across sessions (a stale shiftedAt only makes a path be recomputed) */
  public clock: number
  /** a path was cached since the last clear (a decoder of states only never fills the path columns) */
  private pathsUsed: boolean
  /** what a depth error says: "encode value", "decode state", "decode patch" */
  public what: string
  public nextId: number
  public live: number
  public root: number
  public readonly heap: IdHeap
  public readonly keys: KeyTable
  private readonly server: boolean
  private stack: Int32Array
  /** client: the array ancestors of a path being rebuilt */
  private chain: Int32Array

  constructor (keys: KeyTable, server: boolean) {
    this.server = server
    this.kind = new Uint8Array(64)
    this.type = new Uint16Array(64)
    this.parent = new Int32Array(64)
    this.pos = new Int32Array(64)
    this.size = new Int32Array(64)
    this.depth = new Uint16Array(64)
    // the JS columns have the typed columns' capacity, so allocating an id pushes nothing
    this.kids = new Array<number[] | null>(64).fill(null)
    this.maps = new Array<MapInfo | null>(64).fill(null)
    this.paths = server ? [] : new Array<string | null>(64).fill(null)
    this.suffix = server ? [] : new Array<string | null>(64).fill(null)
    this.pathAt = new Int32Array(64)
    this.pathElem = new Int32Array(64)
    this.shiftedAt = new Int32Array(64)
    this.clock = 0
    this.pathsUsed = false
    this.what = server ? "encode value" : "decode state"
    this.nextId = 0
    this.live = 0
    this.root = -1
    this.heap = new IdHeap()
    this.keys = keys
    this.stack = new Int32Array(64)
    this.chain = new Int32Array(16)
  }

  /** forgets every node; every id ever used is below nextId (a snapshot sets nextId before it creates nodes) */
  public clear (): void {
    this.revision++
    this.observers?.clear()
    this.identities?.fill(undefined)
    this.kind.fill(0, 0, this.nextId)
    this.kids.fill(null, 0, this.nextId)
    this.maps.fill(null, 0, this.nextId)
    if (this.pathsUsed) {
      this.paths.fill(null, 0, this.nextId)
      this.suffix.fill(null, 0, this.nextId)
      this.pathsUsed = false
    }
    this.nextId = 0
    this.live = 0
    this.root = -1
    this.heap.clear()
    this.keys.clear()
  }

  /** doubles the capacity, or grows it to exactly n */
  private grow (n = this.kind.length * 2): void {
    const kind = new Uint8Array(n); kind.set(this.kind); this.kind = kind
    const type = new Uint16Array(n); type.set(this.type); this.type = type
    const parent = new Int32Array(n); parent.set(this.parent); this.parent = parent
    const pos = new Int32Array(n); pos.set(this.pos); this.pos = pos
    const size = new Int32Array(n); size.set(this.size); this.size = size
    const depth = new Uint16Array(n); depth.set(this.depth); this.depth = depth
    const pathAt = new Int32Array(n); pathAt.set(this.pathAt); this.pathAt = pathAt
    const pathElem = new Int32Array(n); pathElem.set(this.pathElem); this.pathElem = pathElem
    const shiftedAt = new Int32Array(n); shiftedAt.set(this.shiftedAt); this.shiftedAt = shiftedAt
    // the JS columns: one array of nulls appended to each (a native copy, not a push per id)
    const nulls = new Array<null>(n - this.kids.length).fill(null)
    this.kids = this.kids.concat(nulls)
    this.maps = this.maps.concat(nulls)
    if (!this.server) {
      this.paths = this.paths.concat(nulls)
      this.suffix = this.suffix.concat(nulls)
    }
  }

  /** lowest free id */
  public nextFree (): number {
    if (this.heap.n) { return this.heap.pop() }
    const id = this.nextId++
    if (id === this.kind.length) { this.grow() }
    return id
  }

  /** creates a node at a given id (`nextFree()` or a snapshot id) and links it into its parent */
  public init (id: number, kind: number, type: number, size: number, parent: number, pos: number): void {
    const depth = parent < 0 ? 0 : this.depth[parent]! + 1
    if (depth >= MAX_DEPTH) { tooDeep(this.what) }
    this.kind[id] = kind
    this.type[id] = type
    this.size[id] = size
    this.parent[id] = parent
    this.pos[id]! = pos
    this.depth[id] = depth
    this.live++
    if (kind === MAP_NODE) { this.maps[id] = NO_SLOTS }
    if (parent < 0) {
      this.root = id
      // the root's path is "": the array chain of a path check ends here
      this.pathAt[id] = 0
      this.pathElem[id] = -1
    } else {
      this.setKid(parent, pos, id)
    }
  }

  /** the slots of a map node */
  public mapOf (id: number): MapInfo {
    return this.maps[id]!
  }

  /**
   * Live node IDs refer to initialized rows in every parallel column. A null
   * children row represents all scalar positions. Callers validate wire slots
   * or iterate the live row, so indexed reads within it are dense.
   */
  public kid (id: number, pos: number): number {
    const k = this.kids[id] as number[] | null
    return k === null ? -1 : k[pos]!
  }

  public setKid (id: number, pos: number, child: number): void {
    this.revision++
    if (this.observers) { for (const notify of this.observers) { notify(id, pos) } }
    let k = this.kids[id] as number[] | null
    if (k === null) {
      const n = this.kind[id]! === MAP_NODE ? this.mapOf(id).keys.length : this.size[id]!
      k = this.kids[id] = new Array<number>(n).fill(-1)
    }
    k[pos] = child
  }

  /** frees the child subtree at a position, if any, and clears an absent mark */
  public clearKid (id: number, pos: number): void {
    const k = this.kids[id] as number[] | null
    if (k !== null && k[pos]! !== -1) {
      if (k[pos]! >= 0) { this.free(k[pos]!) }
      k[pos] = -1
    }
  }

  /** frees a subtree: its ids return to the heap and its map slots release their key-table entries */
  public free (id: number): void {
    this.revision++
    let stack = this.stack
    stack[0] = id
    let sp = 1
    while (sp > 0) {
      const n = stack[--sp]!
      const k = this.kids[n] as number[] | null
      if (k !== null) {
        for (let i = 0; i < k.length; i++) {
          if (k[i]! >= 0) {
            if (sp === stack.length) {
              const next = new Int32Array(sp * 2); next.set(stack); stack = this.stack = next
            }
            stack[sp++] = k[i]!
          }
        }
        this.kids[n] = null
      }
      if (this.kind[n] === MAP_NODE) {
        const keyIds = this.mapOf(n).keyIds
        for (let i = 0; i < keyIds.length; i++) {
          if (keyIds[i]! >= 0) { this.keys.release(keyIds[i]!) }
        }
        this.maps[n] = null
      }
      if (this.observers) { for (const notify of this.observers) { notify(n, -1) } }
      if (this.identities) { this.identities[n] = undefined }
      if (this.refs) { this.refs[n] = undefined }
      this.kind[n] = FREE
      if (!this.server) {
        this.paths[n] = null
        this.suffix[n] = null
      }
      this.live--
      this.heap.push(n)
    }
  }

  // ------------------------------------------------------------------ arrays

  /** inserts an empty position at i (0 <= i <= size) */
  public arrayInsert (id: number, i: number): void {
    const n = this.size[id]!++
    const k = this.kids[id] as number[] | null
    if (k === null) { return }
    if (i === n) { k.push(-1); return }
    k.splice(i, 0, -1)
    this.shiftedAt[id] = this.tick()
    this.reindex(k, i + 1)
  }

  /** removes position i (its subtree must be freed already) */
  public arrayRemove (id: number, i: number): void {
    this.size[id]!--
    const k = this.kids[id] as number[] | null
    if (k === null) { return }
    if (i === k.length - 1) { k.pop(); return }
    k.splice(i, 1)
    this.shiftedAt[id] = this.tick()
    this.reindex(k, i)
  }

  /**
   * the clock value of a new shift. The clock values are stored in Int32 columns: when the clock would pass
   * MAX_CLOCK, the path cache is dropped and the clock starts again (every path is then computed afresh).
   */
  private tick (): number {
    this.revision++
    if (this.clock === MAX_CLOCK) {
      this.paths.fill(null, 0, this.nextId)
      this.shiftedAt.fill(0, 0, this.nextId)
      this.clock = 0
    }
    return ++this.clock
  }

  private reindex (k: number[], from: number): void {
    const pos = this.pos
    for (let j = from; j < k.length; j++) {
      const c = k[j]!
      if (c >= 0) { pos[c] = j }
    }
  }

  // ------------------------------------------------------------------ paths

  /** JSON pointer segment of a position */
  public segment (types: readonly TypeInfo[], parent: number, pos: number): string {
    const kind = this.kind[parent]
    if (kind === TYPED_NODE) { return types[this.type[parent]!]!.esc[pos]! }
    if (kind === MAP_NODE) { return escapeKey(this.mapOf(parent).keys[pos]!) }
    return "" + pos
  }

  /**
   * whether the cached path of a node (not the root) is still valid: no array on it shifted, and no array's own
   * path was recomputed, since. Each step goes to a strict ancestor and the root's pathElem is -1, so it ends.
   */
  public pathValid (id: number): boolean {
    // the caller has checked the common case: no array shifted since (pathAt[id] === clock)
    let at = this.pathAt[id]!
    let e = this.pathElem[id]!
    while (e >= 0) {
      const a = this.parent[e]!
      if (this.shiftedAt[a]! > at || this.pathAt[a]! > at) { return false }
      at = this.pathAt[a]!
      e = this.pathElem[a]!
    }
    return true
  }

  /**
   * A node's path, cached, when its cached path is missing or stale: from the path of its nearest array when that one
   * is current, else by rebuildPath
   */
  public computePath (types: readonly TypeInfo[], id: number): string {
    const suffix = this.suffix[id] ?? this.computeSuffix(types, id)
    const e = this.pathElem[id]!
    let path: string
    if (e < 0) {
      // no array above: the fixed suffix
      path = suffix
    } else {
      const a = this.parent[e]!
      const above = a === this.root ? "" : this.paths[a] as string | null
      // the common case: the array's path is current (computed at this clock)
      if (above === null || a !== this.root && this.pathAt[a]! !== this.clock) { return this.rebuildPath(types, id) }
      path = above + "/" + this.pos[e] + suffix
    }
    this.setPath(id, path)
    return path
  }

  /**
   * computePath when the path of the nearest array is not current: the chain of array ancestors is walked up to the
   * first path that is current (computed at this clock), or to the top, then every path on the way down is checked
   * against the one above it and rebuilt from it if needed (from the array's path, the element's index and the
   * suffix). One walk: a rebuild costs the number of arrays on the path (checking each level against the root instead
   * was quadratic in it).
   */
  private rebuildPath (types: readonly TypeInfo[], id: number): string {
    let chain = this.chain
    let n = 0
    let c = id
    let above = ""
    for (;;) {
      if (this.suffix[c] === null) { this.computeSuffix(types, c) }
      if (n === chain.length) {
        const next = new Int32Array(n * 2); next.set(chain); chain = this.chain = next
      }
      chain[n++] = c
      const e = this.pathElem[c]!
      if (e < 0) {
        // no array above: the path is the fixed suffix (a cached one keeps its clock, so paths below stay valid)
        n--
        above = this.suffix[c]!
        if (this.paths[c] === null) { this.setPath(c, above) }
        break
      }
      const a = this.parent[e]!
      if (a === this.root) { break }
      const p = this.paths[a] as string | null
      if (p !== null && this.pathAt[a]! === this.clock) {
        above = p
        break
      }
      c = a
    }
    // `above` is the current path of the array of chain[n - 1]; down the chain, each node's array is chain[i + 1]
    while (n > 0) {
      c = chain[--n]!
      const e = this.pathElem[c]!
      const a = this.parent[e]!
      const cached = this.paths[c] as string | null
      if (cached !== null && this.shiftedAt[a]! <= this.pathAt[c]! && this.pathAt[a]! <= this.pathAt[c]!) {
        above = cached
      } else {
        above = above + "/" + this.pos[e] + this.suffix[c]!
        this.setPath(c, above)
      }
    }
    return above
  }

  private setPath (id: number, path: string): void {
    this.paths[id] = path
    this.pathAt[id] = this.clock
    this.pathsUsed = true
  }

  /** sets pathElem and suffix of a node (and of its ancestors below its nearest array, once per node) */
  private computeSuffix (types: readonly TypeInfo[], id: number): string {
    const p = this.parent[id]!
    let suffix: string
    if (this.kind[p] === ARRAY_NODE) {
      this.pathElem[id] = id
      suffix = ""
    } else if (p === this.root) {
      this.pathElem[id] = -1
      suffix = "/" + this.segment(types, p, this.pos[id]!)
    } else {
      const above = this.suffix[p] ?? this.computeSuffix(types, p)
      this.pathElem[id] = this.pathElem[p]!
      suffix = above + "/" + this.segment(types, p, this.pos[id]!)
    }
    this.suffix[id] = suffix
    return suffix
  }

  // ------------------------------------------------------------------ maps

  /** the slots of a map node, to append to: the first slot creates the map's MapInfo */
  private ownSlots (id: number): MapInfo {
    const m = this.maps[id]!
    return m !== NO_SLOTS ? m : (this.maps[id] = new MapInfo())
  }

  /** appends a slot for a new key; keyId = key-table id or -1 */
  public mapAppend (id: number, key: string, keyId: number): number {
    const m = this.ownSlots(id)
    const slot = m.keys.length
    m.keys.push(key)
    m.keyIds.push(keyId)
    const k = this.kids[id] as number[] | null
    if (k !== null) { k.push(-1) }
    if (m.slotOf !== null) { m.slotOf.set(key, slot) }
    else if (this.server && slot >= SCAN_SLOTS) { this.buildSlotOf(m) }
    return slot
  }

  /** appends a hole (snapshot decode) */
  public mapHole (id: number): void {
    const m = this.ownSlots(id)
    m.keys.push(undefined)
    m.keyIds.push(-1)
    m.holes++
    const k = this.kids[id] as number[] | null
    if (k !== null) { k.push(-1) }
  }

  /** slot of a key, -1 if absent */
  public slotOf (id: number, key: string): number {
    const m = this.mapOf(id)
    if (m.slotOf === null && m.keys.length > SCAN_SLOTS) { this.buildSlotOf(m) }
    if (m.slotOf !== null) {
      const s = m.slotOf.get(key)
      return s === undefined ? -1 : s
    }
    const keys = m.keys
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] === key) { return i }
    }
    return -1
  }

  /** whether a slot holds a key */
  public hasSlot (id: number, slot: number): boolean {
    const keys = this.mapOf(id).keys
    return slot < keys.length && keys[slot] !== undefined
  }

  /** removes a key: its subtree must be freed already; leaves a hole, then compacts by the shared rule */
  public mapRemove (id: number, slot: number): void {
    const m = this.mapOf(id)
    if (m.slotOf !== null) { m.slotOf.delete(m.keys[slot]!) }
    if (m.keyIds[slot]! >= 0) { this.keys.release(m.keyIds[slot]!) }
    m.keys[slot] = undefined
    m.keyIds[slot] = -1
    m.holes++
    if (m.holes >= COMPACT_MIN_HOLES && m.holes * 2 > m.keys.length) { this.compact(id, m) }
  }

  private compact (id: number, m: MapInfo): void {
    const keys: Array<string | undefined> = []
    const keyIds: number[] = []
    const old = this.kids[id] as number[] | null
    const kids: number[] = []
    for (let s = 0; s < m.keys.length; s++) {
      if (m.keys[s] === undefined) { continue }
      const slot = keys.length
      keys.push(m.keys[s])
      keyIds.push(m.keyIds[s]!)
      if (old !== null) {
        const c = old[s]!
        kids.push(c)
        if (c >= 0) { this.pos[c] = slot }
      }
    }
    m.keys = keys
    m.keyIds = keyIds
    m.holes = 0
    this.kids[id] = old === null ? null : kids
    if (m.slotOf !== null) {
      m.slotOf = null
      if (keys.length > SCAN_SLOTS) { this.buildSlotOf(m) }
    }
  }

  private buildSlotOf (m: MapInfo): void {
    const map = new Map<string, number>()
    for (let s = 0; s < m.keys.length; s++) {
      const key = m.keys[s]
      if (key !== undefined) { map.set(key, s) }
    }
    m.slotOf = map
  }

  /** after a snapshot decode: ids below nextId that are not live are free */
  public rebuildFree (): void {
    this.heap.clear()
    for (let id = 0; id < this.nextId; id++) {
      if (this.kind[id] === FREE) { this.heap.push(id) }
    }
  }

  /** makes room for ids below n (snapshot decode with explicit ids), exactly: n is bounded by the snapshot size */
  public reserve (n: number): void {
    if (this.kind.length < n) { this.grow(n) }
  }
}
