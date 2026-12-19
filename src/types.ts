// Public types.

/**
 * a declared type: its prop names, or a class (named by the class name; its props are the own properties of an
 * instance made with `new Class()`, without constructor arguments, and its instances get the type by prototype)
 */
export type TypeDef = readonly string[] | (new (...args: never[]) => object)
export type TypeDefs = Readonly<Record<string, TypeDef>>

export interface AddPatch {
  op: "add"
  path: string
  value: unknown
}

export interface ReplacePatch {
  op: "replace"
  path: string
  value: unknown
  /** the value before the change; encoded and decoded too */
  oldValue?: unknown
}

export interface RemovePatch {
  op: "remove"
  path: string
  /** the value before the change; encoded and decoded too */
  oldValue?: unknown
}

/** a JSON Patch (RFC 6902) operation that patchpack encodes */
export type JsonPatch = AddPatch | ReplacePatch | RemovePatch
declare const preparedField: unique symbol

/** An opaque reference to a scalar slot on one encoder's live typed object. */
export interface PreparedField {
  readonly [preparedField]: true
}

declare const preparedObject: unique symbol

/** An opaque reference to one encoder's live typed object. */
export interface PreparedObject {
  readonly [preparedObject]: true
}

export type PreparedValue = null | boolean | number | string

export interface PreparedReplacement {
  readonly field: PreparedField
  readonly value: PreparedValue
}

export type JsonPatchOp = JsonPatch["op"]

/**
 * what the decoding functions accept: a Uint8Array (a Node Buffer too), an ArrayBuffer (a WebSocket with
 * `binaryType = "arraybuffer"`), a SharedArrayBuffer or a DataView; an Int8Array or Uint8ClampedArray is read as
 * its bytes
 */
export type BinaryInput = Uint8Array | Int8Array | Uint8ClampedArray | ArrayBufferLike | DataView

/** options of `encodeValue` and `decodeValue` */
export interface ValueOptions {
  /** declared types: arrays of prop names or classes; objects that fit a type are written without keys */
  types?: TypeDefs | undefined
  /** declared value strings, encoded as an index (enum-like values) */
  strings?: readonly string[] | undefined
}

export interface DecoderOptions extends ValueOptions {
  /** generated per-type functions: true, false or "auto" (default: on when `new Function` is allowed) */
  codegen?: boolean | "auto" | undefined
}

export interface EncoderOptions extends DecoderOptions {
  /** session key table capacity, default 4096; 0 = off (the decoder takes it from the snapshot) */
  maxKeys?: number | undefined
  /** longest array the encoder accepts, default 2^28 (the decoder is bounded by the message size) */
  maxArrayLength?: number | undefined
  /** every patch message carries the session epoch, so a decoder that missed a `reset` throws (one byte) */
  sessionCheck?: boolean | undefined
}

export interface SnapshotOptions {
  /** include the declared types and strings (default true); without them the decoder must declare the same */
  types?: boolean | undefined
}

export interface CodecStats {
  /** live nodes (objects and arrays) in the schema */
  nodes: number
  /** free node ids kept for reuse (below the highest id ever used on the encoder, below the highest live id of the snapshot on a decoder that joined late) */
  freeIds: number
  /** live entries of the session key table */
  keys: number
  /** declared types */
  types: number
}

/** Pairs of typed scalar fields, indexed by the order of the object pointers. */
export interface BytePairOptions {
  readonly paths: readonly string[]
  readonly fields: readonly [string, string]
  /** Optional typed scalar pointer for an unsigned counter below 2^28. */
  readonly prefix?: string
}

/** Each word holds a local path index in bits 0–15, then the two unsigned bytes. */
export interface BytePairEncoder {
  /** Worst-case capacity required by encodeInto for count pairs. */
  maxBytes(count: number): number
  encode(words: Uint32Array, prefix?: number): Uint8Array<ArrayBuffer>
  /** Returns bytes written. Discard the destination contents on failure. */
  encodeInto(words: Uint32Array, destination: Uint8Array, prefix?: number): number
}

export interface BytePairDecoder {
  /** Counter of the last successful decode, when configured. */
  readonly prefixValue: number | undefined
  /** Returns the number of decoded words. Discard destination contents on failure. */
  decodeInto(message: BinaryInput, destination: Uint32Array): number
}

/** @experimental Mutable local indices for typed byte pairs. */
export type PairRegistryOptions = Omit<BytePairOptions, "paths">

/** @experimental Dispose when the layout is no longer needed. */
export interface PairRegistry {
  register(index: number, path: string): void
  unregister(index: number): void
  dispose(): void
}

declare const locationBrand: unique symbol

/** One occurrence of a container in an encoder session. Never reconstruct it from its index. */
export interface PatchLocation {
  readonly [locationBrand]: true
  readonly index: number
  /** Shared, immutable name-to-slot table for typed objects only. */
  readonly fields: Readonly<Record<string, number | undefined>> | undefined
}

/** Synchronous pre-order notification for snapshot nodes and newly encoded subtrees. */
export type LocationListener = (
  value: object, location: PatchLocation, parent: PatchLocation | undefined, key: string | number | undefined
) => void

/** Queued in call order. Values are read at finish time. Reusable after finish or clear. */
export interface PatchBatch {
  readonly length: number
  addAt(location: PatchLocation, key: string | number, value: unknown): void
  replaceAt(location: PatchLocation, key: string | number, value: unknown, oldValue?: unknown): void
  removeAt(location: PatchLocation, key: string | number, oldValue?: unknown): void
  patch(patch: JsonPatch): void
  clear(): void
  finish(): Uint8Array<ArrayBuffer>
}
