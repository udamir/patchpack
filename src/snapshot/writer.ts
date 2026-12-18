import { Writer, allocBytes } from "../codec/writer"
import { Reader } from "../codec/reader"
import { SNAPSHOT, F_IDS, F_POOL, F_FINGERPRINT, F_EPOCH, F_MAXKEYS, NODE_ID_LIMIT } from "../codec/tags"
import type { KeyTable } from "../schema/keys"

// Snapshot sections (SPEC "Snapshot") shared by the encoder and the decoder.

/** @internal writes pre-order node id runs as (zigzag start delta, length) pairs */
export const writeIdRuns = (w: Writer, runs: Int32Array, n: number): void => {
  w.varint(n)
  let prev = 0
  for (let i = 0; i < n; i++) {
    const d = runs[2 * i]! - prev
    w.varint(d >= 0 ? 2 * d : -2 * d - 1)
    w.varint(runs[2 * i + 1]!)
    prev = runs[2 * i]! + runs[2 * i + 1]!
  }
}

/** @internal reads node id runs; every run is non-empty, its ids below NODE_ID_LIMIT (they fit the Int32Array) */
export const readIdRuns = (r: Reader): Int32Array => {
  const n = r.varint()
  r.need(n * 2)
  const runs = new Int32Array(2 * n)
  let prev = 0
  for (let i = 0; i < n; i++) {
    const z = r.varint()
    const start = prev + (z & 1 ? -(z + 1) / 2 : z / 2)
    const len = r.varint()
    if (start < 0 || len === 0 || start + len > NODE_ID_LIMIT) { r.malformed() }
    runs[2 * i] = start
    runs[2 * i + 1] = len
    prev = start + len
  }
  return runs
}

/**
 * @internal
 * Key section: varint K; varint R, R × (gap from the end of the previous run, length); K strings in id order.
 * Returns the id after the last live entry (0 without entries).
 */
export const writeKeySection = (w: Writer, keys: KeyTable): number => {
  const runs: number[] = []
  for (let id = 0; id < keys.nextId; id++) {
    if (keys.refs[id]! <= 0) { continue }
    const n = runs.length
    if (n && runs[n - 2]! + runs[n - 1]! === id) {
      runs[n - 1]!++
    } else {
      runs.push(id, 1)
    }
  }
  w.varint(keys.count)
  w.varint(runs.length / 2)
  let end = 0
  for (let i = 0; i < runs.length; i += 2) {
    w.varint(runs[i]! - end)
    w.varint(runs[i + 1]!)
    end = runs[i]! + runs[i + 1]!
  }
  for (let id = 0; id < keys.nextId; id++) {
    if (keys.refs[id]! > 0) { w.str(keys.str[id]!) }
  }
  return end
}

/** the parts of a snapshot, in wire order; a section is null when its flag is not set */
interface SnapshotParts {
  flags: number
  fingerprint: number
  epoch: number
  typeBytes: Uint8Array | null
  stringBytes: Uint8Array | null
  maxKeys: number
  keys: Writer | null
  body: Writer
  trailer: Writer | null
  pool: Writer
}

/** @internal concatenates the header, body, id trailer and string pool */
export const assembleSnapshot = (s: SnapshotParts): Uint8Array<ArrayBuffer> => {
  const flags = s.flags
  const h = new Writer(64, false)
  h.u8(SNAPSHOT)
  h.varint(flags)
  if (flags & (F_IDS | F_POOL)) { h.varint(s.body.pos) }
  if (s.trailer !== null && flags & F_POOL) { h.varint(s.trailer.pos) }
  if (flags & F_FINGERPRINT) {
    h.ensure(4)
    const f = s.fingerprint
    h.buf[h.pos++] = f & 0xff
    h.buf[h.pos++] = (f >>> 8) & 0xff
    h.buf[h.pos++] = (f >>> 16) & 0xff
    h.buf[h.pos++] = f >>> 24
  }
  if (flags & F_EPOCH) { h.varint(s.epoch) }
  if (s.typeBytes !== null) { h.bytes(s.typeBytes) }
  if (s.stringBytes !== null) { h.bytes(s.stringBytes) }
  if (flags & F_MAXKEYS) { h.varint(s.maxKeys) }
  const out = allocBytes(h.pos + (s.keys?.pos ?? 0) + s.body.pos + (s.trailer?.pos ?? 0) + s.pool.pos)
  let p = 0
  for (const w of [h, s.keys, s.body, s.trailer, s.pool]) {
    if (w !== null) {
      out.set(w.buf.subarray(0, w.pos), p)
      p += w.pos
    }
  }
  return out
}
