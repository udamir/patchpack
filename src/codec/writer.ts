import { FIXSTR, FIXSTR_MAX, FIXNEG, FIXNEG_MIN, FIX_COUNT_MAX, FIXINT_MAX, FIXTYPED, TYPED, STR, UINT, NEGINT, FLOAT32, FLOAT64, DATE, BINARY } from "./tags"
import { CHUNK, SHORT_ENCODE, RETAINED_LEVELS } from "../limits"
import { asciiPrefix, utf8Write, utf8Length, textEncoder } from "./utf8"
import { timeOf } from "./binary"
import { f64, f32, fb, A0, A1, A2, A3, A4, A5, A6, A7, B0, B1, B2, B3 } from "./float"
import { fail } from "../errors"

const EMPTY = new Uint8Array(0)

/** @internal a buffer of n bytes: LIMIT (not a RangeError) when the engine cannot allocate it */
export const allocBytes = (n: number): Uint8Array<ArrayBuffer> => {
  try {
    return new Uint8Array(n)
  } catch {
    return fail("LIMIT", `Cannot encode: a message of ${n} bytes is more than this engine can allocate`)
  }
}

/** @internal (exported for tests) bytes of a varint */
export const varintSize = (v: number): number =>
  v < 0x80 ? 1 : v < 0x4000 ? 2 : v < 0x200000 ? 3 : v < 0x10000000 ? 4 : v < 0x800000000 ? 5 : 1 + varintSize(Math.floor(v / 128))

/**
 * @internal
 * Byte writer.
 * - A chunk writer (patch messages) writes into 64 KB chunks and returns each message as a view (`finish`), so
 *   a message stays valid after later writes: a full chunk is replaced, never overwritten. A message larger
 *   than a chunk gets an exact-size buffer of its own, and the next message starts a fresh chunk.
 * - A private writer (`chunked` false) is restarted with `reset` and read through `buf` / `pos`.
 */
export class Writer {
  public buf: Uint8Array<ArrayBuffer>
  public pos: number
  /** start of the unfinished message */
  public start: number
  /** smallest buffer allocated */
  private readonly min: number
  private readonly chunked: boolean

  constructor (min = CHUNK, chunked = true) {
    this.min = min
    this.chunked = chunked
    this.buf = EMPTY
    this.pos = 0
    this.start = 0
  }

  /** makes room for n more bytes */
  public ensure (n: number): void {
    if (this.pos + n > this.buf.length) { this.grow(n) }
  }

  /**
   * makes room for `extra` bytes and then the UTF-8 of `s` (`n` UTF-16 units): 3 bytes per unit, or its exact UTF-8
   * length when the engine cannot allocate that (an ASCII string needs a third), so that LIMIT means the string itself
   * does not fit
   */
  public ensureUtf8 (extra: number, s: string, n: number): void {
    if (this.pos + extra + 3 * n > this.buf.length) { this.growUtf8(extra, s, n) }
  }

  private growUtf8 (extra: number, s: string, n: number): void {
    try {
      this.grow(extra + 3 * n)
    } catch {
      this.grow(extra + utf8Length(s))
    }
  }

  private grow (n: number): void {
    const used = this.pos - this.start
    const need = used + n
    let next: Uint8Array<ArrayBuffer>
    try {
      next = new Uint8Array(need <= this.min ? this.min : need * 2)
    } catch {
      // twice the size may be more than the engine allocates while the size itself is not
      next = allocBytes(need)
    }
    if (used > 0) {
      if (this.buf.length === 0) { fail("UNSUPPORTED", "Cannot encode: the output buffer was transferred during encoding") }
      next.set(this.buf.subarray(this.start, this.pos))
    }
    this.buf = next
    this.pos = used
    this.start = 0
  }

  /** returns the bytes written since the last finish as a view, and starts a new message */
  public finish (): Uint8Array<ArrayBuffer> {
    if (this.pos === this.start) { return new Uint8Array(0) }
    if (this.buf.length === 0) { fail("UNSUPPORTED", "Cannot encode: the output buffer was transferred during encoding") }
    if (this.buf.length > this.min && this.chunked) {
      // an oversized message: copy it out exactly, so the large buffer is not kept by later messages (LIMIT, not a
      // RangeError, when the copy cannot be allocated: the writer is left as it was)
      const out = allocBytes(this.pos - this.start)
      out.set(this.buf.subarray(this.start, this.pos))
      this.buf = EMPTY
      this.pos = 0
      this.start = 0
      return out
    }
    const view = this.buf.subarray(this.start, this.pos)
    this.start = this.pos
    return view
  }

  /** drops the bytes of an unfinished message */
  public rewind (): void {
    if (this.buf.length === 0) { this.start = 0 }
    this.pos = this.start
  }

  /** restarts a private writer at offset 0, keeping its buffer unless it is larger than `max` */
  public reset (max: number): void {
    if (this.buf.length > max) { this.buf = EMPTY }
    this.pos = 0
    this.start = 0
  }

  public u8 (b: number): void {
    this.ensure(1)
    this.buf[this.pos++] = b
  }

  /** unsigned varint, v < 2^53 */
  public varint (v: number): void {
    this.ensure(8)
    const b = this.buf
    let p = this.pos
    if (v > 0x7fffffff) {
      // split off the low 28 bits with integer arithmetic (float % is a slow runtime call)
      const hi = Math.floor(v / 0x10000000)
      let lo = v - hi * 0x10000000
      b[p++] = (lo & 0x7f) | 0x80; lo >>>= 7
      b[p++] = (lo & 0x7f) | 0x80; lo >>>= 7
      b[p++] = (lo & 0x7f) | 0x80; lo >>>= 7
      b[p++] = lo | 0x80
      v = hi
    }
    while (v > 0x7f) {
      b[p++] = (v & 0x7f) | 0x80
      v >>>= 7
    }
    b[p++] = v
    this.pos = p
  }

  /** a tag with a count folded into it (fixed form, count <= 15) or followed by a varint count */
  public header (fixTag: number, tag: number, n: number): void {
    if (n <= FIX_COUNT_MAX) {
      this.u8(fixTag | n)
    } else {
      this.u8(tag)
      this.varint(n)
    }
  }

  /** header of a typed object: the type index */
  public typed (ti: number): void {
    this.header(FIXTYPED, TYPED, ti)
  }

  public bytes (src: Uint8Array): void {
    this.ensure(src.length)
    this.buf.set(src, this.pos)
    this.pos += src.length
  }

  /** a number with the smallest tag that keeps it exact */
  public num (v: number): void {
    // At five varint bytes the tag makes the integer longer than an exact float32.
    if ((v >= 0x10000000 || v < -0x10000000) && Math.fround(v) === v) {
      this.float32(v)
      return
    }
    if ((v | 0) === v) {
      if (v >= 0) {
        if (v <= FIXINT_MAX) { this.u8(v); return }
        this.ensure(6)
        this.buf[this.pos++] = UINT
        this.varint(v)
      } else if (v >= FIXNEG_MIN) {
        this.u8(FIXNEG | (v - FIXNEG_MIN))
      } else {
        this.ensure(6)
        this.buf[this.pos++] = NEGINT
        this.varint(-v - 1)
      }
    } else if (Math.floor(v) === v && v < 2 ** 53 && v > -(2 ** 53)) {
      this.ensure(9)
      if (v > 0) {
        this.buf[this.pos++] = UINT
        this.varint(v)
      } else {
        this.buf[this.pos++] = NEGINT
        this.varint(-v - 1)
      }
    } else if (Math.fround(v) === v) {
      this.float32(v)
    } else {
      this.f64(FLOAT64, v)
    }
  }

  private float32 (v: number): void {
    this.ensure(5)
    f32[0] = v
    const b = this.buf
    const p = this.pos
    b[p] = FLOAT32
    b[p + 1] = fb[B0]!; b[p + 2] = fb[B1]!; b[p + 3] = fb[B2]!; b[p + 4] = fb[B3]!
    this.pos = p + 5
  }

  /** tag + float64 */
  public f64 (tag: number, v: number): void {
    this.ensure(9)
    f64[0] = v
    const b = this.buf
    const p = this.pos
    b[p] = tag
    b[p + 1] = fb[A0]!; b[p + 2] = fb[A1]!; b[p + 3] = fb[A2]!; b[p + 4] = fb[A3]!
    b[p + 5] = fb[A4]!; b[p + 6] = fb[A5]!; b[p + 7] = fb[A6]!; b[p + 8] = fb[A7]!
    this.pos = p + 9
  }

  public date (d: Date): void {
    this.f64(DATE, timeOf(d))
  }

  /** a binary value: its bytes */
  public binary (bytes: Uint8Array): void {
    this.u8(BINARY)
    this.varint(bytes.length)
    this.bytes(bytes)
  }

  /** inline string: tag with the UTF-16 length up to 31 units, else 0xC4 + UTF-8 byte length */
  public str (s: string): void {
    const n = s.length
    if (n > FIXSTR_MAX) { this.longStr(s, n); return }
    this.ensure(1 + 3 * n)
    const b = this.buf
    const p = this.pos
    b[p] = FIXSTR | n
    const i = asciiPrefix(b, p + 1, s, n)
    this.pos = i < n ? utf8Write(b, p + 1 + i, s, i, n) : p + 1 + n
  }

  private longStr (s: string, n: number): void {
    const max = 3 * n
    const reserved = varintSize(max)
    this.ensureUtf8(1 + reserved, s, n)
    const b = this.buf
    const at = this.pos
    const body = at + 1 + reserved
    let end: number
    if (n <= SHORT_ENCODE) {
      end = utf8Write(b, body, s, 0, n)
    } else {
      end = body + textEncoder.encodeInto(s, b.subarray(body, body + max)).written
    }
    const len = end - body
    const size = varintSize(len)
    if (size < reserved) {
      b.copyWithin(at + 1 + size, body, end)
      end -= reserved - size
    }
    b[at] = STR
    this.pos = at + 1
    this.varint(len)
    this.pos = end
  }

  /** tag of a pooled string (snapshots): the UTF-16 length; the bytes go to the pool */
  public strTag (n: number): void {
    if (n <= FIXSTR_MAX) {
      this.u8(FIXSTR | n)
    } else {
      this.u8(STR)
      this.varint(n)
    }
  }

  /** raw UTF-8 bytes of s, no header */
  public utf8 (s: string, n: number): void {
    this.ensureUtf8(0, s, n)
    const b = this.buf
    const p = this.pos
    if (n <= SHORT_ENCODE) {
      const i = asciiPrefix(b, p, s, n)
      this.pos = i < n ? utf8Write(b, p + i, s, i, n) : p + n
    } else {
      this.pos = p + textEncoder.encodeInto(s, b.subarray(p, p + 3 * n)).written
    }
  }
}

// Patch messages and detached values of every encoder go into shared chunk writers, one per nesting level: a
// message is written and finished within one synchronous call, and an encode called from a toJSON inside
// another one gets the next level, so the outer message is never rewound or overwritten.
const levels: Writer[] = []
let level = 0

/** @internal the chunk writer of the next nesting level, rewound; pair with `releaseWriter` */
export const acquireWriter = (): Writer => {
  let w: Writer
  if (level < RETAINED_LEVELS) {
    w = levels[level] ?? (levels[level] = new Writer())
    w.rewind()
  } else {
    w = new Writer()
  }
  level++
  return w
}

/** @internal */
export const releaseWriter = (): void => {
  level--
}
