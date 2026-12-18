import { IdHeap } from "./heap"
import { MAX_KEY_LENGTH, DEFAULT_MAX_KEYS } from "../codec/tags"

/**
 * @internal
 * Session key table: map keys stored once and referenced by id, reference-counted by the live map slots that
 * use them. Ids are reused lowest-first. A literal key enters the table when it is written in a patch value or
 * a reset snapshot (both sides make the same decision from the same data); a late-join snapshot carries the
 * live entries in its key section.
 */
export class KeyTable {
  public str: string[]
  public refs: Int32Array
  public count: number
  public max: number
  public nextId: number
  public readonly heap: IdHeap

  constructor (max = DEFAULT_MAX_KEYS) {
    this.str = []
    this.refs = new Int32Array(16).fill(-1)
    this.count = 0
    this.max = max
    this.nextId = 0
    this.heap = new IdHeap()
  }

  public clear (): void {
    this.str = []
    this.refs.fill(-1)
    this.count = 0
    this.nextId = 0
    this.heap.clear()
  }

  /** whether a new key enters the table (same rule on both sides) */
  public accepts (key: string): boolean {
    return key.length <= MAX_KEY_LENGTH && this.count < this.max
  }

  /** adds a key with one reference; returns its id */
  public add (key: string): number {
    const id = this.heap.n ? this.heap.pop() : this.nextId++
    this.set(id, key)
    this.refs[id] = 1
    return id
  }

  /** stores a key at a given id (snapshot decode) with no references */
  public set (id: number, key: string): void {
    if (id >= this.refs.length) {
      const next = new Int32Array(Math.max(this.refs.length * 2, id + 1)).fill(-1)
      next.set(this.refs)
      this.refs = next
    }
    while (this.str.length < id) { this.str.push("") }
    this.str[id] = key
    this.refs[id] = 0
    this.count++
  }

  /** a live entry (a snapshot entry counts from the moment it is read, before its slots are) */
  public live (id: number): boolean {
    return id < this.nextId && this.refs[id]! >= 0
  }

  public release (id: number): void {
    if (--this.refs[id]! === 0) {
      this.refs[id] = -1
      this.dropped(this.str[id]!)
      this.str[id] = ""
      this.count--
      this.heap.push(id)
    }
  }

  /** hook for the server table's index */
  protected dropped (_key: string): void {}

  /** after a snapshot decode: ids below nextId without entry are free; false if an entry has no slot */
  public rebuildFree (): boolean {
    this.heap.clear()
    for (let id = 0; id < this.nextId; id++) {
      if (this.refs[id] === 0) { return false }
      if (this.refs[id]! < 0) { this.heap.push(id) }
    }
    return true
  }
}

/** @internal the encoder's key table: also indexes the keys */
export class ServerKeyTable extends KeyTable {
  /** key → id */
  public readonly idOf: Map<string, number>

  constructor (max?: number) {
    super(max)
    this.idOf = new Map()
  }

  public override clear (): void {
    super.clear()
    this.idOf.clear()
  }

  public override set (id: number, key: string): void {
    super.set(id, key)
    this.idOf.set(key, id)
  }

  protected override dropped (key: string): void {
    this.idOf.delete(key)
  }
}
