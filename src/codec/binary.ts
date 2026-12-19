import { fail } from "../errors"

// Brand checks and reads through the intrinsic getters and methods, which use the internal slots and run no user
// code: an own or inherited `buffer`, `byteOffset`, `byteLength`, `getTime`, `constructor` or `Symbol.species`
// cannot change what a binary value or Date is or what is read from it, and values from another realm (an iframe,
// `vm`) are read the same way. Decoder inputs other than a plain Uint8Array are turned into one this way too; a
// plain one is read as it is (see inputBytes for what that trusts).

/** an intrinsic accessor, called with `.call(value)`; throws a TypeError when `value` lacks its internal slot */
type Getter<T> = (this: unknown) => T

const getter = <T>(proto: object, name: string | symbol): Getter<T> =>
  Object.getOwnPropertyDescriptor(proto, name)!.get as Getter<T>

/** @internal %TypedArray%.prototype */
export const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype) as object
/** @internal SharedArrayBuffer.prototype; null where it is missing (browsers without cross-origin isolation) */
export const SHARED_PROTO: object | null = typeof SharedArrayBuffer === "function" ? SharedArrayBuffer.prototype : null

/** the typed array's constructor name, undefined (no throw) for anything else */
const typedArrayName = getter<string | undefined>(TYPED_ARRAY_PROTO, Symbol.toStringTag)
const typedBuffer = getter<ArrayBufferLike>(TYPED_ARRAY_PROTO, "buffer")
const typedOffset = getter<number>(TYPED_ARRAY_PROTO, "byteOffset")
const typedLength = getter<number>(TYPED_ARRAY_PROTO, "byteLength")
const viewBuffer = getter<ArrayBufferLike>(DataView.prototype, "buffer")
const viewOffset = getter<number>(DataView.prototype, "byteOffset")
const viewLength = getter<number>(DataView.prototype, "byteLength")
const bufferLength = getter<number>(ArrayBuffer.prototype, "byteLength")
const sharedLength: Getter<number> | null = SHARED_PROTO === null ? null : getter<number>(SHARED_PROTO, "byteLength")
const dateValue = Date.prototype.getTime
/** %TypedArray%.prototype.includes: validates its receiver first, so it throws on a detached or out-of-bounds view */
const typedIncludes = (TYPED_ARRAY_PROTO as Uint8Array).includes as (this: unknown, x: number) => boolean

/** whether a brand check passes (the check throws a TypeError when it fails) */
const branded = (v: object, check: Getter<unknown>): boolean => {
  try {
    check.call(v)
    return true
  } catch {
    return false
  }
}

/** @internal an ArrayBuffer of any realm, detached too (its byteLength is then 0) */
export const isArrayBuffer = (v: object): boolean => branded(v, bufferLength)

/** @internal a SharedArrayBuffer of any realm (none where SharedArrayBuffer is missing) */
export const isSharedBuffer = (v: object): boolean => sharedLength !== null && branded(v, sharedLength)

/** @internal a Date of any realm */
export const isDate = (v: object): boolean => branded(v, dateValue)

/** @internal the time value of a Date (any realm), whatever its own or inherited getTime */
export const timeOf = (d: Date): number => dateValue.call(d)

/** @internal whether a typed array's bytes are in shared memory (a SharedArrayBuffer of any realm) */
export const isShared = (v: Uint8Array): boolean => isSharedBuffer(typedBuffer.call(v))

/**
 * @internal the bytes of a typed array or DataView (any realm); throws a TypeError if its buffer is detached or
 * the view is out of the bounds of its (resizable, shrunk) buffer: the DataView getters throw then, the typed array
 * ones give 0, which is checked
 */
export const viewBytes = (v: ArrayBufferView): Uint8Array => {
  if (typedArrayName.call(v) === undefined) {
    return new Uint8Array(viewBuffer.call(v), viewOffset.call(v), viewLength.call(v))
  }
  const n = typedLength.call(v)
  if (n === 0) { typedIncludes.call(v, 0) }
  return new Uint8Array(typedBuffer.call(v), typedOffset.call(v), n)
}

/** a view whose elements are bytes: a DataView, or a Uint8Array, Int8Array or Uint8ClampedArray of any realm */
const byteView = (v: ArrayBufferView): boolean => {
  const name = typedArrayName.call(v)
  return name === undefined || name === "Uint8Array" || name === "Int8Array" || name === "Uint8ClampedArray"
}

/**
 * @internal a decoder input as a plain Uint8Array of this realm, read without copying: a non-empty plain Uint8Array
 * as it is; a Node Buffer, a subclass, a Uint8Array of another realm, an ArrayBuffer, SharedArrayBuffer, DataView
 * or byte typed array as a new plain view of the same bytes, so that their own methods (Buffer's `slice` returns a
 * view) never run; anything else, a detached buffer and an out-of-bounds view are MALFORMED
 */
export const inputBytes = (input: unknown, what: string): Uint8Array =>
  // plain: its constructor is Uint8Array (a Buffer's or a subclass's is not; Object.getPrototypeOf here measured
  // 12% slower on decoding small patches); isView: an object that only inherits from Uint8Array.prototype is not
  // one; an empty, detached or out-of-bounds one (length 0) takes the checked path. What the fast path trusts: the
  // own properties of such an input (also of a subclass instance with an own `constructor: Uint8Array`) are not
  // checked, so an own `length`, `subarray` or `slice` is used as it is (the caller's own object lying to it); reading
  // the length through the intrinsic getter instead measured 10% slower on decoding small patches.
  input instanceof Uint8Array && input.constructor === Uint8Array && ArrayBuffer.isView(input) && input.length !== 0
    ? input
    : otherInput(input, what)

const otherInput = (input: unknown, what: string): Uint8Array => {
  if (typeof input === "object" && input !== null) {
    try {
      if (ArrayBuffer.isView(input)) {
        if (byteView(input)) { return viewBytes(input) }
      } else if (isArrayBuffer(input) || isSharedBuffer(input)) {
        return new Uint8Array(input as ArrayBufferLike)
      }
    } catch {
      return fail("MALFORMED", `Cannot decode ${what}: the buffer is detached or the view is out of its bounds`)
    }
  }
  const got = input === null ? "null" : typeof input === "object" ? Object.prototype.toString.call(input).slice(8, -1) : typeof input
  return fail("MALFORMED", `Cannot decode ${what}: bytes expected (a Uint8Array, Int8Array, Uint8ClampedArray, DataView, ArrayBuffer or SharedArrayBuffer), got ${got}`)
}

/** @internal Pair batches are caller-owned uint32 words. Validate through intrinsic getters. */
export const checkWords = (words: Uint32Array, bytes?: Uint8Array): void => {
  if (typedArrayName.call(words) !== "Uint32Array") { fail("INVALID_OPTION", "Expected Uint32Array words") }
  if (typedLength.call(words) === 0) {
    try { typedIncludes.call(words, 0) }
    catch { fail("INVALID_OPTION", "Detached or out-of-bounds byte pair words") }
  }
  if (bytes !== undefined && (typedArrayName.call(bytes) !== "Uint8Array" ||
    typedBuffer.call(bytes) === typedBuffer.call(words))) {
    fail("INVALID_OPTION", "Expected a Uint8Array on a separate buffer")
  }
}
