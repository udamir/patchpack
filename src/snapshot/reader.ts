import {
  SNAPSHOT, F_TYPES, F_STRINGS, F_KEYS, F_IDS, F_POOL, F_MAXKEYS, F_ADDKEYS, F_FINGERPRINT, F_EPOCH,
  DEFAULT_MAX_KEYS, FIXSTR, FIXTYPED, FIXSTR_MASK, STR, freeIdAllowance,
} from "../codec/tags"
import type { Reader } from "../codec/reader"
import { MAX_OPTION_VALUE, MAX_TYPES } from "../limits"
import { fingerprint } from "../schema/declarations"
import { TypeInfo, newPeerBudget } from "../schema/descriptor"
import { fail } from "../errors"
import { readIdRuns } from "./writer"

/** every flag: bits 0-8, all set */
const ALL_FLAGS = F_TYPES | F_STRINGS | F_KEYS | F_IDS | F_POOL | F_MAXKEYS | F_ADDKEYS | F_FINGERPRINT | F_EPOCH
const NO_TYPES: readonly TypeInfo[] = []
const NO_STRINGS: readonly string[] = []

/** the snapshot header, read before anything changes */
interface Header {
  flags: number
  bodyLength: number
  trailerLength: number
  epoch: number
  types: readonly TypeInfo[]
  strings: readonly string[]
  maxKeys: number
}

/** live key-table entries of a snapshot */
interface KeySection {
  ids: Int32Array
  strings: string[]
  /** the id after the last entry */
  end: number
}

/** explicit node ids of a snapshot: the pre-order id runs */
interface IdTrailer {
  nextId: number
  runs: Int32Array
}

/** Parses and validates sections before a decoder commits a new session. */
export class SnapshotReader {
  private ownFingerprint = -1
  private lastTypeBytes: Uint8Array | null = null
  private lastTypes: readonly TypeInfo[] = []

  constructor(
    private readonly reader: Reader,
    private readonly ownTypes: readonly TypeInfo[],
    private readonly ownStrings: readonly string[],
  ) {}

  public readHeader (snapshot: Uint8Array, length: number): Header {
    const r = this.reader
    if (length === 0 || snapshot[0] !== SNAPSHOT) {
      fail("MALFORMED", "Cannot decode state: not a snapshot (decode patch messages with decode)")
    }
    r.pos = 1
    const flags = r.varint()
    // the flags are the low bits: a value above them has unknown flags (also beyond 32 bits)
    if (flags > ALL_FLAGS) { r.malformed() }
    const sections = flags & (F_IDS | F_POOL)
    const bodyLength = sections ? r.varint() : 0
    const trailerLength = sections === (F_IDS | F_POOL) ? r.varint() : 0
    let print = -1
    if (flags & F_FINGERPRINT) {
      r.need(4)
      const b = r.buf
      const p = r.pos
      print = (b[p]! | b[p + 1]! << 8 | b[p + 2]! << 16 | b[p + 3]! << 24) >>> 0
      r.pos = p + 4
    }
    const epoch = flags & F_EPOCH ? r.varint() : -1
    let types = flags & F_TYPES ? this.readTypes() : NO_TYPES
    let strings = flags & F_STRINGS ? this.readStrings() : NO_STRINGS
    if (flags & F_FINGERPRINT) {
      if (this.ownFingerprint < 0) { this.ownFingerprint = fingerprint(this.ownTypes, this.ownStrings) }
      if (print !== this.ownFingerprint) {
        fail("OUT_OF_SYNC", "Cannot decode state: the encoder declares other types or strings than this decoder (create the PatchDecoder with the same types and strings, or send snapshots with types)")
      }
      types = this.ownTypes
      strings = this.ownStrings
    }
    const maxKeys = flags & F_MAXKEYS ? r.varint() : DEFAULT_MAX_KEYS
    if (maxKeys >= MAX_OPTION_VALUE) { r.malformed() }
    return { flags, bodyLength, trailerLength, epoch, types, strings, maxKeys }
  }

  /** type table; reused when the bytes equal the last one seen (reconnects) */
  private readTypes (): readonly TypeInfo[] {
    const r = this.reader
    const start = r.pos
    const last = this.lastTypeBytes
    if (last !== null && last.length <= r.end - start) {
      const b = r.buf
      let i = 0
      while (i < last.length && b[start + i] === last[i]) { i++ }
      if (i === last.length) {
        r.pos = start + i
        return this.lastTypes
      }
    }
    const n = r.varint()
    if (n > MAX_TYPES) { r.malformed() }
    r.need(n)
    // a peer's table: a small code budget, within the one all peer tables share
    const budget = newPeerBudget()
    const types: TypeInfo[] = []
    for (let i = 0; i < n; i++) {
      const name = this.inlineString()
      const p = r.varint()
      r.need(p)
      const props: string[] = []
      for (let j = 0; j < p; j++) { props.push(this.inlineString()) }
      types.push(new TypeInfo(i, name, props, budget))
    }
    // a copy: the input's memory may be reused for the next message (a receive buffer)
    const bytes = new Uint8Array(r.pos - start)
    bytes.set(r.buf.subarray(start, r.pos))
    this.lastTypeBytes = bytes
    this.lastTypes = types
    return types
  }

  private readStrings (): string[] {
    const r = this.reader
    const n = r.varint()
    r.need(n)
    const list: string[] = []
    for (let i = 0; i < n; i++) { list.push(this.inlineString()) }
    return list
  }

  /** live entries: ascending id runs below maxKeys, each id once; their gaps are bounded by the message size */
  public readKeySection (maxKeys: number, messageLength: number): KeySection {
    const r = this.reader
    const k = r.varint()
    if (k > maxKeys) { r.malformed() }
    r.need(k)
    const n = r.varint()
    r.need(n * 2)
    const ids = new Int32Array(k)
    let count = 0
    let end = 0
    for (let i = 0; i < n; i++) {
      const start = end + r.varint()
      const len = r.varint()
      end = start + len
      if (len === 0 || end > maxKeys || count + len > k) { r.malformed() }
      for (let id = start; id < end; id++) { ids[count++] = id }
    }
    if (count !== k || end - k > freeIdAllowance(messageLength)) { r.malformed() }
    const strings: string[] = []
    for (let i = 0; i < k; i++) { strings.push(this.inlineString()) }
    return { ids, strings, end }
  }

  /**
   * nextId and the pre-order id runs; every node takes a body byte, and the free ids below nextId are bounded by
   * the message size (nextId may exceed the highest live id + 1, which the encoder sends: the rest is free)
   */
  public readIdTrailer (snapshot: Uint8Array, start: number, end: number, bodyLength: number, length: number): IdTrailer {
    const r = this.reader
    r.init(snapshot, start, end)
    const nextId = r.varint()
    const runs = readIdRuns(r)
    if (r.pos !== end) { r.malformed() }
    let live = 0
    for (let i = 0; i < runs.length; i += 2) {
      if (runs[i]! + runs[i + 1]! > nextId) { r.malformed() }
      live += runs[i + 1]!
    }
    if (live > bodyLength || nextId - live > freeIdAllowance(length)) { r.malformed() }
    return { nextId, runs }
  }

  private inlineString (): string {
    const r = this.reader
    const b = r.u8()
    if (b >= FIXSTR && b < FIXTYPED) { return r.units(b & FIXSTR_MASK) }
    if (b === STR) { return r.bytesStr(r.varint()) }
    return r.malformed()
  }
}
