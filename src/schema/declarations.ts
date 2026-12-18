import { Writer } from "../codec/writer"
import type { TypeInfo } from "./descriptor"

// Snapshot sections for the declared types and strings, and their fingerprint.

const section = (write: (w: Writer) => void): Uint8Array => {
  const w = new Writer(256, false)
  write(w)
  return w.buf.slice(0, w.pos)
}

/** @internal types section: varint T; per type: name, varint P, P prop names */
export const encodeTypes = (types: readonly TypeInfo[]): Uint8Array => section((w) => {
  w.varint(types.length)
  for (const t of types) {
    w.str(t.name)
    w.varint(t.props.length)
    for (const p of t.props) { w.str(p) }
  }
})

/** @internal strings section: varint S, S strings */
export const encodeStrings = (strings: readonly string[]): Uint8Array => section((w) => {
  w.varint(strings.length)
  for (const s of strings) { w.str(s) }
})

/**
 * @internal
 * 32-bit FNV-1a of what the decoder needs to agree on: the props of every type, in order, and the declared
 * strings. Type names are left out (they only label errors; class names may differ after minification).
 */
export const fingerprint = (types: readonly TypeInfo[], strings: readonly string[]): number => {
  const bytes = section((w) => {
    w.varint(types.length)
    for (const t of types) {
      w.varint(t.props.length)
      for (const p of t.props) { w.str(p) }
    }
    w.varint(strings.length)
    for (const s of strings) { w.str(s) }
  })
  let h = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    h = Math.imul(h ^ bytes[i]!, 0x01000193)
  }
  return h >>> 0
}
