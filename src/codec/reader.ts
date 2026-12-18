import { decodeUtf8, asciiRead, asciiScan } from "./utf8"
import { f64, f32, fb, A0, A1, A2, A3, A4, A5, A6, A7, B0, B1, B2, B3 } from "./float"
import { SHORT_DECODE } from "../limits"
import { malformed, fail } from "../errors"

// scratch for the UTF-16 units of short non-ASCII strings: the JS loop decodes at most 31 units (fixstr) or
// 16 bytes (0xC4), each byte giving at most one unit; longer strings go through TextDecoder
const scratch = new Uint16Array(64)
const REPLACEMENT = 0xfffd
const EMPTY = new Uint8Array(0)

/**
 * @internal Byte reader over the caller's bytes (no copy). One per decoder.
 * Section boundaries are within the input. Reads use need() or compare against
 * end before indexing, so a valid read always supplies a byte.
 */
export class Reader {
  public buf: Uint8Array
  public pos: number
  public end: number
  /** pooled snapshot strings: the decoded pool and the read position in UTF-16 units */
  public pool: string
  public poolPos: number
  /** what is being decoded (state, patch, value), for error messages */
  public what: string

  constructor () {
    this.buf = EMPTY
    this.pos = 0
    this.end = 0
    this.pool = ""
    this.poolPos = 0
    this.what = "value"
  }

  /** throws MALFORMED, naming what is decoded and where */
  public malformed (): never {
    return malformed(this.what, this.pos)
  }

  public init (buf: Uint8Array, pos: number, end: number): void {
    this.buf = buf
    this.pos = pos
    this.end = end
    this.pool = ""
    this.poolPos = 0
  }

  /** drops the reference to the last input (the caller's buffer is not kept alive by the decoder) */
  public release (): void {
    this.buf = EMPTY
    this.pos = 0
    this.end = 0
  }

  public u8 (): number {
    if (this.pos >= this.end) { this.malformed() }
    return this.buf[this.pos++]!
  }

  /** canonical (no trailing zero group) unsigned LEB128 below 2^53: at most 8 bytes, the 8th below 0x10 */
  public varint (): number {
    const b = this.buf
    let p = this.pos
    if (p < this.end) {
      const x = b[p]!
      if (x < 0x80) { this.pos = p + 1; return x }
    }
    let r = 0
    let mul = 1
    for (let i = 0; i < 8 && p < this.end; i++) {
      const x = b[p++]!
      r += (x & 0x7f) * mul
      if (x < 0x80) {
        if (x === 0 || i === 7 && x > 0x0f) { break }
        this.pos = p
        return r
      }
      mul *= 128
    }
    return this.malformed()
  }

  /** checks that n more bytes exist */
  public need (n: number): void {
    if (n > this.end - this.pos) { this.malformed() }
  }

  public float32 (): number {
    this.need(4)
    const b = this.buf
    const p = this.pos
    fb[B0] = b[p]!; fb[B1] = b[p + 1]!; fb[B2] = b[p + 2]!; fb[B3] = b[p + 3]!
    this.pos = p + 4
    return f32[0]!
  }

  public float64 (): number {
    this.need(8)
    const b = this.buf
    const p = this.pos
    fb[A0] = b[p]!; fb[A1] = b[p + 1]!; fb[A2] = b[p + 2]!; fb[A3] = b[p + 3]!
    fb[A4] = b[p + 4]!; fb[A5] = b[p + 5]!; fb[A6] = b[p + 6]!; fb[A7] = b[p + 7]!
    this.pos = p + 8
    return f64[0]!
  }

  /** a binary value: a copy, so that it never shares memory with the input */
  public binary (): Uint8Array<ArrayBuffer> {
    const n = this.varint()
    this.need(n)
    const p = this.pos
    let out: Uint8Array<ArrayBuffer>
    try {
      out = new Uint8Array(n)
    } catch {
      return fail("LIMIT", `Cannot decode ${this.what}: a binary value of ${n} bytes is more than this engine can allocate`)
    }
    out.set(this.buf.subarray(p, p + n))
    this.pos = p + n
    return out
  }

  /** inline string of n UTF-16 units (fixstr) */
  public units (n: number): string {
    const b = this.buf
    const p = this.pos
    if (n > this.end - p) { this.malformed() }
    if (asciiScan(b, p, n) === n) {
      this.pos = p + n
      return n > SHORT_DECODE ? decodeUtf8(b, p, p + n) : asciiRead(b, p, n)
    }
    return this.utf8(n, this.end)
  }

  /** inline string of n UTF-8 bytes */
  public bytesStr (n: number): string {
    const p = this.pos
    if (n > this.end - p) { this.malformed() }
    if (n > SHORT_DECODE) {
      this.pos = p + n
      return decodeUtf8(this.buf, p, p + n)
    }
    if (asciiScan(this.buf, p, n) === n) {
      this.pos = p + n
      return asciiRead(this.buf, p, n)
    }
    return this.utf8(Infinity, p + n)
  }

  /**
   * Decodes UTF-8 up to `maxUnits` UTF-16 units or up to byte `end` (short strings only), with the WHATWG
   * decoder's error handling, so it gives exactly what TextDecoder gives for the same bytes: an invalid or
   * truncated sequence becomes one U+FFFD per maximal subpart.
   */
  private utf8 (maxUnits: number, end: number): string {
    const b = this.buf
    let p = this.pos
    let k = 0
    while (p < end && k < maxUnits) {
      const c = b[p++]!
      if (c < 0x80) { scratch[k++] = c; continue }
      let need: number
      let cp: number
      let lo = 0x80
      let hi = 0xbf
      if (c >= 0xc2 && c <= 0xdf) {
        need = 1; cp = c & 0x1f
      } else if (c >= 0xe0 && c <= 0xef) {
        need = 2; cp = c & 0x0f
        if (c === 0xe0) { lo = 0xa0 } else if (c === 0xed) { hi = 0x9f }
      } else if (c >= 0xf0 && c <= 0xf4) {
        need = 3; cp = c & 0x07
        if (c === 0xf0) { lo = 0x90 } else if (c === 0xf4) { hi = 0x8f }
      } else {
        scratch[k++] = REPLACEMENT
        continue
      }
      // continuation bytes; a byte out of range is not consumed (it starts the next sequence)
      for (; need > 0; need--) {
        const d = p < end ? b[p]! : 0
        if (d < lo || d > hi) { break }
        p++
        cp = (cp << 6) | (d & 0x3f)
        lo = 0x80
        hi = 0xbf
      }
      if (need > 0) {
        scratch[k++] = REPLACEMENT
      } else if (cp >= 0x10000) {
        scratch[k++] = 0xd800 + ((cp - 0x10000) >> 10)
        scratch[k++] = 0xdc00 + (cp & 0x3ff)
      } else {
        scratch[k++] = cp
      }
    }
    if (maxUnits !== Infinity && k !== maxUnits) { this.malformed() }
    this.pos = p
    return String.fromCharCode.apply(null, scratch.subarray(0, k) as unknown as number[])
  }

  /** pooled string of n UTF-16 units */
  public pooled (n: number): string {
    const p = this.poolPos
    if (p + n > this.pool.length) { this.malformed() }
    this.poolPos = p + n
    return this.pool.slice(p, p + n)
  }
}
