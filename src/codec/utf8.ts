import { isShared } from "./binary"
import { fail } from "../errors"

// UTF-8 helpers. Lone surrogates are written as U+FFFD (EF BF BD), exactly as TextEncoder does, so a value
// string keeps its UTF-16 length through a round trip (the pooled snapshot strings rely on that).

export const textEncoder = new TextEncoder()
/**
 * @internal (exported for tests) ignoreBOM: a leading U+FEFF is data, not a byte-order mark (it must not be stripped
 * from the pool)
 */
export const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true })

/**
 * bytes [start, end) decoded by TextDecoder, which replaces invalid UTF-8 and throws only when browsers refuse a
 * view of shared memory (a SharedArrayBuffer: a TypeError; those bytes are decoded from a copy) or when the string
 * would be longer than the engine allows (LIMIT)
 */
export const decodeUtf8 = (b: Uint8Array, start: number, end: number): string => {
  try {
    return textDecoder.decode(b.subarray(start, end))
  } catch {
    return decodeRefused(b, start, end)
  }
}

const decodeRefused = (b: Uint8Array, start: number, end: number): string => {
  if (isShared(b)) {
    try {
      return textDecoder.decode(b.slice(start, end))
    } catch {
      // too long as well: below
    }
  }
  return fail("LIMIT", `Cannot decode a string of ${end - start} bytes: longer than this engine's longest string`)
}

/** writes the leading ASCII units of s[0..n) at buf[p]; returns how many it wrote */
export const asciiPrefix = (buf: Uint8Array, p: number, s: string, n: number): number => {
  let i = 0
  for (; i < n; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0x80) { break }
    buf[p + i] = c
  }
  return i
}

/** writes s[i..n) as UTF-8 at buf[p]; the caller has ensured 3 bytes per unit; returns the new position */
export const utf8Write = (buf: Uint8Array, p: number, s: string, i: number, n: number): number => {
  for (; i < n; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) {
      buf[p++] = c
    } else if (c < 0x800) {
      buf[p++] = 0xc0 | (c >> 6)
      buf[p++] = 0x80 | (c & 0x3f)
    } else if (c < 0xd800 || c > 0xdfff) {
      buf[p++] = 0xe0 | (c >> 12)
      buf[p++] = 0x80 | ((c >> 6) & 0x3f)
      buf[p++] = 0x80 | (c & 0x3f)
    } else {
      const d = c < 0xdc00 && i + 1 < n ? s.charCodeAt(i + 1) : 0
      if (d >= 0xdc00 && d <= 0xdfff) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00)
        buf[p++] = 0xf0 | (cp >> 18)
        buf[p++] = 0x80 | ((cp >> 12) & 0x3f)
        buf[p++] = 0x80 | ((cp >> 6) & 0x3f)
        buf[p++] = 0x80 | (cp & 0x3f)
        i++
      } else {
        buf[p++] = 0xef
        buf[p++] = 0xbf
        buf[p++] = 0xbd
      }
    }
  }
  return p
}

/** UTF-8 byte length of s (lone surrogates count 3, as U+FFFD) */
export const utf8Length = (s: string): number => {
  const n = s.length
  let len = n
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) { continue }
    if (c < 0x800) { len += 1; continue }
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < n) {
      const d = s.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) { len += 2; i++; continue }
    }
    len += 2
  }
  return len
}

/** whether s has no lone surrogates (map keys must not: U+FFFD would merge distinct keys) */
export const wellFormed = (s: string): boolean => {
  const n = s.length
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i)
    if ((c & 0xf800) !== 0xd800) { continue }
    if (c >= 0xdc00 || i + 1 === n) { return false }
    const d = s.charCodeAt(++i)
    if (d < 0xdc00 || d > 0xdfff) { return false }
  }
  return true
}

/** A flat ASCII string. The caller has checked that [p, p + n) is inside the buffer. */
export const asciiRead = (b: Uint8Array, p: number, n: number): string => {
  switch (n) {
    case 0: return ""
    case 1: return String.fromCharCode(b[p]!)
    case 2: return String.fromCharCode(b[p]!, b[p + 1]!)
    case 3: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!)
    case 4: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!)
    case 5: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!)
    case 6: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!)
    case 7: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!)
    case 8: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!)
    case 9: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!, b[p + 8]!)
    case 10: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!, b[p + 8]!, b[p + 9]!)
    case 11: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!, b[p + 8]!, b[p + 9]!, b[p + 10]!)
    case 12: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!, b[p + 8]!, b[p + 9]!, b[p + 10]!, b[p + 11]!)
    case 13: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!, b[p + 8]!, b[p + 9]!, b[p + 10]!, b[p + 11]!, b[p + 12]!)
    case 14: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!, b[p + 8]!, b[p + 9]!, b[p + 10]!, b[p + 11]!, b[p + 12]!, b[p + 13]!)
    case 15: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!, b[p + 8]!, b[p + 9]!, b[p + 10]!, b[p + 11]!, b[p + 12]!, b[p + 13]!, b[p + 14]!)
    case 16: return String.fromCharCode(b[p]!, b[p + 1]!, b[p + 2]!, b[p + 3]!, b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!, b[p + 8]!, b[p + 9]!, b[p + 10]!, b[p + 11]!, b[p + 12]!, b[p + 13]!, b[p + 14]!, b[p + 15]!)
    default: return String.fromCharCode.apply(null, b.subarray(p, p + n) as unknown as number[])
  }
}

/** number of leading ASCII bytes of b[p..p+n) */
export const asciiScan = (b: Uint8Array, p: number, n: number): number => {
  let i = 0
  while (i < n && b[p + i]! < 0x80) { i++ }
  return i
}
