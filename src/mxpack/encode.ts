'use strict'
const Buffer = require('buffer').Buffer

// tslint:disable: no-bitwise
const [TArrayBuffer, TString, TFloat, TBinary] = [-1, -2, -3, -4]

// Faster for short strings than buffer.write
const utf8Write = (arr: Buffer, offset: number, str: string) => {
  let c = 0
  for (let i = 0, l = str.length; i < l; i++) {
    c = str.charCodeAt(i)
    if (c < 0x80) {
      arr[offset++] = c
    } else if (c < 0x800) {
      arr[offset++] = 0xc0 | (c >> 6)
      arr[offset++] = 0x80 | (c & 0x3f)
    } else if (c < 0xd800 || c >= 0xe000) {
      arr[offset++] = 0xe0 | (c >> 12)
      arr[offset++] = 0x80 | (c >> 6) & 0x3f
      arr[offset++] = 0x80 | (c & 0x3f)
    } else {
      i++
      c = 0x10000 + (((c & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff))
      arr[offset++] = 0xf0 | (c >> 18)
      arr[offset++] = 0x80 | (c >> 12) & 0x3f
      arr[offset++] = 0x80 | (c >> 6) & 0x3f
      arr[offset++] = 0x80 | (c & 0x3f)
    }
  }
}

// Faster for short strings than Buffer.byteLength
const utf8Length = (str: string): number => {
  let [c, length] = [0, 0]
  for (let i = 0, l = str.length; i < l; i++) {
    c = str.charCodeAt(i)
    if (c < 0x80) {
      length += 1
    } else if (c < 0x800) {
      length += 2
    } else if (c < 0xd800 || c >= 0xe000) {
      length += 3
    } else {
      i++
      length += 4
    }
  }
  return length
}

export interface IEncodeContext {
  bytes: number[]
  defers: any[]
}

export interface IEncoderParams {
  microOptLen: number
  encodeCacheMaxSize: number
}

export class Encoder<T extends IEncodeContext> {
  private _cache = new Map()
  private _microOptLen: number
  private _encodeCacheMaxSize: number

  constructor(params?: IEncoderParams) {
    this._microOptLen = params ? params.microOptLen : 32
    this._encodeCacheMaxSize = params ? params.encodeCacheMaxSize : 1024
  }

  public encodeString (value: string, context: T): number {
    const { bytes, defers } = context
    let size
    const length = value.length > this._microOptLen
      ? Buffer.byteLength(value)
      : utf8Length(value)

    if (length < 0x20) { // fixstr
      bytes.push(length | 0xa0)
      size = 1
    } else if (length < 0x100) { // str 8
      bytes.push(0xd9, length)
      size = 2
    } else if (length < 0x10000) { // str 16
      bytes.push(0xda, length >> 8, length)
      size = 3
    } else if (length < 0x100000000) { // str 32
      bytes.push(0xdb, length >> 24, length >> 16, length >> 8, length)
      size = 5
    } else {
      throw new Error("String too long")
    }

    defers.push([bytes.length, length, TString, value])
    return size + length
  }

  protected encodeNumber (value: number, context: T): number {
    const { bytes, defers } = context
    if (Math.floor(value) !== value || !isFinite(value)) { // float 64
      bytes.push(0xcb)
      defers.push([bytes.length, 8, TFloat, value])
      return 9
    }

    if (value >= 0) {
      if (value < 0x80) { // positive fixnum
        bytes.push(value)
        return 1
      }
      if (value < 0x100) { // uint 8
        bytes.push(0xcc, value)
        return 2
      }
      if (value < 0x10000) { // uint 16
        bytes.push(0xcd, value >> 8, value)
        return 3
      }
      if (value < 0x100000000) { // uint 32
        bytes.push(0xce, value >> 24, value >> 16, value >> 8, value)
        return 5
      }
      // uint 64
      const hi = (value / Math.pow(2, 32)) >> 0
      const lo = value >>> 0
      bytes.push(0xcf, hi >> 24, hi >> 16, hi >> 8, hi, lo >> 24, lo >> 16, lo >> 8, lo)
      return 9
    } else {
      if (value >= -0x20) { // negative fixnum
        bytes.push(value)
        return 1
      }
      if (value >= -0x80) { // int 8
        bytes.push(0xd0, value)
        return 2
      }
      if (value >= -0x8000) { // int 16
        bytes.push(0xd1, value >> 8, value)
        return 3
      }
      if (value >= -0x80000000) { // int 32
        bytes.push(0xd2, value >> 24, value >> 16, value >> 8, value)
        return 5
      }
      // int 64
      const hi = Math.floor(value / Math.pow(2, 32))
      const lo = value >>> 0
      bytes.push(0xd3, hi >> 24, hi >> 16, hi >> 8, hi, lo >> 24, lo >> 16, lo >> 8, lo)
      return 9
    }
  }

  protected encodeDate (value: Date, context: T): number {
    const time = value.getTime()
    const hi = Math.floor(time / Math.pow(2, 32))
    const lo = time >>> 0
    context.bytes.push(0xd7, 0, hi >> 24, hi >> 16, hi >> 8, hi, lo >> 24, lo >> 16, lo >> 8, lo)
    return 10
  }

  protected encodeBuffer (value: Buffer, context: T): number {
    let size
    const length = value.length

    if (length < 0x100) { // bin 8
      context.bytes.push(0xc4, length)
      size = 2
    } else if (length < 0x10000) { // bin 16
      context.bytes.push(0xc5, length >> 8, length)
      size = 3
    } else if (length < 0x100000000) { // bin 32
      context.bytes.push(0xc6, length >> 24, length >> 16, length >> 8, length)
      size = 5
    } else {
      throw new Error("Buffer too large")
    }

    context.defers.push([context.bytes.length, length, TBinary, value])
    return size + length
  }

  protected encodeArrayBuffer (value: ArrayBuffer, context: T): number {
    const { bytes, defers } = context
    let size
    const length = value.byteLength

    if (length < 0x100) { // ext 8
      bytes.push(0xc7, length, 0)
      size = 3
    } else if (length < 0x10000) { // ext 16
      bytes.push(0xc8, length >> 8, length, 0)
      size = 4
    } else if (length < 0x100000000) { // ext 32
      bytes.push(0xc9, length >> 24, length >> 16, length >> 8, length, 0)
      size = 6
    } else {
      throw new Error("ArrayBuffer too large")
    }
    defers.push([bytes.length, length, TArrayBuffer, value])
    return size + length
  }

  protected encodeArray (value: any[], context: T): number {
    const { bytes } = context
    let size
    const length = value.length
    if (length < 0x10) { // fixarray
      bytes.push(length | 0x90)
      size = 1
    } else if (length < 0x10000) { // array 16
      bytes.push(0xdc, length >> 8, length)
      size = 3
    } else if (length < 0x100000000) { // array 32
      bytes.push(0xdd, length >> 24, length >> 16, length >> 8, length)
      size = 5
    } else {
      throw new Error("Array too large")
    }

    for (const item of value) {
      size += this.encodeAny(item, context)
    }
    return size
  }

  protected encodeMapKey (key: any, context: T): number {
    if (this._cache.has(key)) {
      const buffer = this._cache.get(key)
      context.defers.push([context.bytes.length, buffer.length, TBinary, buffer])
      return buffer.length
    }
    if (this._cache.size > this._encodeCacheMaxSize) {
      return this.encodeAny(key, context)
    }
    const keyBytes: number[] = []
    const size = this.encodeAny(key, { bytes: keyBytes, defers: [] as any[] } as T)
    const keyBuffer = Buffer.allocUnsafe(size)
    for (let i = 0, l = keyBytes.length; i < l; i++) {
      keyBuffer[i] = keyBytes[i]
    }
    utf8Write(keyBuffer, keyBytes.length, key)
    context.defers.push([context.bytes.length, size, TBinary, keyBuffer])
    this._cache.set(key, keyBuffer)
    return size
  }

  protected encodeMap (value: any, context: T): number {
    const { bytes } = context
    const keys = Object.keys(value).filter((key) => typeof value[key] !== "function")
    let size
    const length = keys.length
    if (length < 0x10) { // fixmap
      bytes.push(length | 0x80)
      size = 1
    } else if (length < 0x10000) { // map 16
      bytes.push(0xde, length >> 8, length)
      size = 3
    } else if (length < 0x100000000) { // map 32
      bytes.push(0xdf, length >> 24, length >> 16, length >> 8, length)
      size = 5
    } else {
      throw new Error("Object too large")
    }

    for (const key of keys) {
      size += this.encodeMapKey(key, context)
      size += this.encodeAny(value[key], context)
    }

    return size
  }

  protected encodeObject (value: any, context: T): number {
    if (value === null) {
      context.bytes.push(0xc0)
      return 1
    }

    if (Array.isArray(value)) {
      return this.encodeArray(value, context)
    }

    if (value instanceof Date) { // fixext 8 / Date
      return this.encodeDate(value, context)
    }

    if (value instanceof Buffer) {
     return this.encodeBuffer(value, context)
    }

    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      const arraybuffer = ArrayBuffer.isView(value) ? value.buffer : value
      return this.encodeArrayBuffer(arraybuffer, context)
    }

    if (typeof value.toJSON === "function") {
      return this.encodeAny(value.toJSON(), context)
    }

    return this.encodeMap(value, context)
  }

  protected encodeAny (value: any, context: T): number {
    switch (typeof value) {
      case "string": return this.encodeString(value, context)
      case "number": return this.encodeNumber(value, context)
      case "object": return this.encodeObject(value, context)
      case "boolean": // false/true
        context.bytes.push(value ? 0xc3 : 0xc2)
        return 1
      case "undefined": // fixext 1 / undefined
        context.bytes.push(0xd4, 0, 0)
        return 3
      default:
        throw new Error("Could not encode")
    }
  }

  public buildBuffer (bytes: number[], defers: any[], size: number):Buffer {
    const buffer = Buffer.allocUnsafe(size)

    let defer
    let [deferIndex, deferWritten, nextOffset, offset] = [0, 0, -1, 0]
    if (defers.length > 0) {
      defer = defers[deferIndex]
      nextOffset = defer[0]
    }

    for (let i = 0, l = bytes.length; i < l; i++) {
      buffer[deferWritten + i] = bytes[i]
      while (i + 1 === nextOffset) {
        const [,deferLength, type, data] = defer
        offset = deferWritten + nextOffset

        if (type === TBinary) {
          if (deferLength > this._microOptLen) {
            data.copy(buffer, offset, 0, deferLength)
          } else {
            for (let j = 0; j < deferLength; j++) {
              buffer[offset + j] = data[j]
            }
          }
        } else if (type === TString) {
          if (deferLength > this._microOptLen) {
            buffer.write(data, offset, deferLength, 'utf8')
          } else {
            utf8Write(buffer, offset, data)
          }
        } else if (type === TFloat) {
          buffer.writeDoubleBE(data, offset)
        } else if (type === TArrayBuffer) {
          const arr = new Uint8Array(data)
          for (let k = 0; k < deferLength; k++) {
            buffer[offset + k] = arr[k]
          }
        }

        deferWritten += deferLength
        if (++deferIndex < defers.length) {
          defer = defers[deferIndex]
          nextOffset = defer[0]
        } else {
          break
        }
      }
    }
    return buffer
  }

  public encode (value: any): Buffer {
    const bytes: number[] = []
    const defers: any[] = []
    const size = this.encodeAny(value, { defers, bytes } as T)
    return this.buildBuffer(bytes, defers, size)
  }
}
