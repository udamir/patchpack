// A consumer of the packed package (CI: type-checked with the oldest supported TypeScript and the latest, against
// the tarball). It is not part of the test suite: it imports "patchpack" as an installed dependency.
import {
  PatchEncoder, PatchDecoder, PatchPack, PatchpackError, applyDecodedPatches, encodeValue, decodeValue,
  type JsonPatch, type AddPatch, type ReplacePatch, type RemovePatch, type BinaryInput, type EncoderOptions,
  type DecoderOptions, type ValueOptions, type SnapshotOptions, type CodecStats, type TypeDef, type TypeDefs, type PatchpackErrorCode,
  type PatchLocation, type PatchBatch, type LocationListener, type PairRegistry, type PairRegistryOptions,
  type BytePairEncoder, type BytePairDecoder, type BytePairOptions,
  type JsonPatchOp, type PreparedField, type PreparedObject, type PreparedReplacement,
} from "patchpack"
import * as entry from "patchpack"

/** true when A and B are the same type (`any` equals only `any`): a declaration widened to `any` fails the checks */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
const assertType = <T extends true>(): T | undefined => undefined

class Point { x = 0; y = 0 }
const types: TypeDefs = { Point, User: ["name", "age"] }
const options: EncoderOptions = { types, strings: ["on"], maxKeys: 10, maxArrayLength: undefined, sessionCheck: true, codegen: "auto" }
const decoderOptions: DecoderOptions = { types, strings: undefined, codegen: false }
const valueOptions: ValueOptions = { types }
const snapshotOptions: SnapshotOptions = { types: false }

const enc = new PatchEncoder(options)
const dec = new PatchDecoder(decoderOptions)
const state = { users: [{ name: "a", age: 1 }], p: new Point() }

// the checks below need a lib that tells ArrayBuffer from SharedArrayBuffer (ES2024): with ES2022 they are the same
// type to TypeScript 5.7, and any Uint8Array would pass for a Uint8Array<ArrayBuffer>
// @ts-expect-error a view of shared memory is not a Uint8Array<ArrayBuffer>
const sharedView: Uint8Array<ArrayBuffer> = new Uint8Array(new SharedArrayBuffer(1))
void sharedView

// every encoding function returns Uint8Array<ArrayBuffer>: a BufferSource and an ArrayBuffer-backed view
const outputs: Array<Uint8Array<ArrayBuffer>> = [
  enc.reset(state, snapshotOptions), enc.snapshot(state), enc.encode({ op: "add", path: "/users/-", value: 1 }),
  enc.encode([]), enc.encodeValue(1), encodeValue(1, valueOptions), new PatchPack({ Point }).encodeState(state), PatchPack.encode(1),
]
for (const m of outputs) {
  const source: BufferSource = m
  const buffer: ArrayBuffer = m.buffer
  void new Blob([m])
  void new Response(m)
  void source
  void buffer
}

// what the decoders accept
const inputs: BinaryInput[] = [
  new Uint8Array(1), new Int8Array(1), new Uint8ClampedArray(1), new ArrayBuffer(1), new SharedArrayBuffer(1),
  new DataView(new ArrayBuffer(1)), new Uint8Array(new SharedArrayBuffer(1)),
]
for (const input of inputs) {
  dec.decodeValue(input)
  decodeValue(input, valueOptions)
  PatchPack.decode(input)
}

// patches: a union narrowed by op
const typed = dec.decodeState<typeof state>(outputs[0]!)
const users: Array<{ name: string, age: number }> = typed.users
const patches: JsonPatch[] = dec.decode(enc.encode([
  { op: "add", path: "/users/-", value: { name: "b", age: 2 } },
  { op: "remove", path: "/users/0", oldValue: { name: "a", age: 1 } },
]))
for (const p of patches) {
  if (p.op !== "remove") { const value: unknown = p.value; void value }
  if (p.op !== "add") { const old: unknown = p.oldValue; void old }
}
applyDecodedPatches(typed, patches)
const add: AddPatch = { op: "add", path: "/x", value: 1 }
const replace: ReplacePatch = { op: "replace", path: "/x", value: 1, oldValue: undefined }
const remove: RemovePatch = { op: "remove", path: "/x" }
enc.encode([add, replace, remove])

// decoded values are unknown unless typed by the caller; patches are JsonPatch[]
const input = new Uint8Array(0)
const anyState = (): unknown => dec.decodeState(input)
const typedState = (): { a: number } => dec.decodeState<{ a: number }>(input)
const value = (): string => dec.decodeValue<string>(input)
assertType<Equal<ReturnType<typeof anyState>, unknown>>()
assertType<Equal<ReturnType<typeof dec.decodeState<{ a: number }>>, { a: number }>>()
assertType<Equal<ReturnType<typeof dec.decodeState>, unknown>>()
assertType<Equal<ReturnType<typeof dec.decode>, JsonPatch[]>>()
assertType<Equal<ReturnType<typeof dec.decodeValue<string>>, string>>()
assertType<Equal<ReturnType<typeof dec.decodeValue>, unknown>>()
assertType<Equal<ReturnType<typeof decodeValue<string>>, string>>()
assertType<Equal<ReturnType<typeof enc.encode>, Uint8Array<ArrayBuffer>>>()
assertType<Equal<typeof dec.stats, CodecStats>>()
assertType<Equal<typeof enc.stats, CodecStats>>()
assertType<Equal<CodecStats, { nodes: number, freeIds: number, keys: number, types: number }>>()
assertType<Equal<ConstructorParameters<typeof PatchEncoder>, [options?: EncoderOptions | undefined]>>()
assertType<Equal<ConstructorParameters<typeof PatchDecoder>, [options?: DecoderOptions | undefined]>>()
assertType<Equal<PatchpackError["code"], PatchpackErrorCode>>()
void typedState
void value
// @ts-expect-error a move is not a JsonPatch
enc.encode({ op: "move", from: "/a", path: "/b" })
// @ts-expect-error snapshot options are { types }
enc.reset({}, { strings: [] })

// the whole public shape of each export: a member widened to `any`, made writable, added or removed fails these (the
// private members, untyped in the declarations, are not part of `keyof`)
type Shape<C> = Pick<C, keyof C>
assertType<Equal<Shape<PatchEncoder>, {
  readonly stats: CodecStats
  bindState: (state: unknown, onBind: LocationListener, options?: SnapshotOptions) => Uint8Array<ArrayBuffer>
  location: (path: string) => PatchLocation
  beginBatch: () => PatchBatch
  createBytePairs: (options: PairRegistryOptions) => BytePairEncoder & PairRegistry
  prepareBytePairs: (options: BytePairOptions) => BytePairEncoder
  reset: (state: unknown, options?: SnapshotOptions) => Uint8Array<ArrayBuffer>
  snapshot: (state: unknown, options?: SnapshotOptions) => Uint8Array<ArrayBuffer>
  prepareField: (path: string) => PreparedField | undefined
  prepareObject: (path: string) => PreparedObject | undefined
  prepareObjectField: (object: PreparedObject, key: string) => PreparedField | undefined
  encodePrepared: (patches: readonly (JsonPatch | PreparedReplacement)[]) => Uint8Array<ArrayBuffer>
  encode: (patch: JsonPatch | readonly JsonPatch[]) => Uint8Array<ArrayBuffer>
  encodeValue: (value: unknown) => Uint8Array<ArrayBuffer>
}>>()
assertType<Equal<Shape<PatchDecoder>, {
  readonly stats: CodecStats
  createBytePairs: (options: PairRegistryOptions) => BytePairDecoder & PairRegistry
  prepareBytePairs: (options: BytePairOptions) => BytePairDecoder
  decodeState: <T = unknown>(input: BinaryInput) => T
  bindState: <T = unknown>(message: BinaryInput) => T
  applyBound: (message: BinaryInput, onChange?: (target: object, key: string | number) => void) => void
  decode: (message: BinaryInput) => JsonPatch[]
  decodeValue: <T = unknown>(input: BinaryInput) => T
}>>()
assertType<Equal<Shape<PatchPack>, {
  encodeState: (state: unknown, includeTypes?: boolean, updateSchema?: boolean) => Uint8Array<ArrayBuffer>
  decodeState: <T = unknown>(buffer: BinaryInput) => T
  encodePatch: (patch: JsonPatch, updateSchema?: boolean) => Uint8Array<ArrayBuffer>
  decodePatch: (buffer: BinaryInput) => JsonPatch
  encode: (value: unknown) => Uint8Array<ArrayBuffer>
  decode: (buffer: BinaryInput) => unknown
}>>()
assertType<Equal<Shape<typeof PatchPack>, {
  prototype: PatchPack
  encode: (value: unknown) => Uint8Array<ArrayBuffer>
  decode: (buffer: BinaryInput) => unknown
}>>()
assertType<Equal<ConstructorParameters<typeof PatchPack>, [types?: TypeDefs | undefined]>>()
// the static side of the other classes: a static member added fails these (PatchpackError has Error's, as the lib
// declares them, and no other)
assertType<Equal<Shape<typeof PatchEncoder>, { prototype: PatchEncoder }>>()
assertType<Equal<Shape<typeof PatchDecoder>, { prototype: PatchDecoder }>>()
assertType<Equal<Omit<Shape<typeof PatchpackError>, keyof ErrorConstructor>, {}>>()
assertType<Equal<Shape<typeof PatchpackError>["prototype"], PatchpackError>>()
// every value export by name: one added or removed fails this (type-only exports cannot be enumerated: each type is
// imported and asserted above or below by itself)
assertType<Equal<keyof typeof entry, "PatchEncoder" | "PatchDecoder" | "PatchPack" | "PatchpackError" | "applyDecodedPatches" | "encodeValue" | "decodeValue">>()
assertType<Equal<typeof applyDecodedPatches, (state: unknown, patches: readonly JsonPatch[]) => void>>()
// an Error (its members as the TypeScript lib declares them) with a read-only code
assertType<Equal<Omit<PatchpackError, keyof Error>, { readonly code: PatchpackErrorCode }>>()
assertType<Equal<Pick<PatchpackError, keyof Error>, Pick<Error, keyof Error>>>()
assertType<Equal<ConstructorParameters<typeof PatchpackError>, [code: PatchpackErrorCode, message: string]>>()
assertType<Equal<typeof encodeValue, (value: unknown, options?: ValueOptions) => Uint8Array<ArrayBuffer>>>()
assertType<Equal<typeof decodeValue, <T = unknown>(bytes: BinaryInput, options?: ValueOptions) => T>>()
// type parameter defaults: a call without a type argument gives unknown (not any)
const noTypeArgument = [dec.decodeState(input), dec.decodeValue(input), decodeValue(input), new PatchPack().decodeState(input)] as const
assertType<Equal<typeof noTypeArgument, readonly [unknown, unknown, unknown, unknown]>>()

// the option, patch and input types, exactly
assertType<Equal<EncoderOptions, {
  types?: TypeDefs | undefined
  strings?: readonly string[] | undefined
  codegen?: boolean | "auto" | undefined
  maxKeys?: number | undefined
  maxArrayLength?: number | undefined
  sessionCheck?: boolean | undefined
}>>()
assertType<Equal<DecoderOptions, { types?: TypeDefs | undefined, strings?: readonly string[] | undefined, codegen?: boolean | "auto" | undefined }>>()
assertType<Equal<ValueOptions, { types?: TypeDefs | undefined, strings?: readonly string[] | undefined }>>()
assertType<Equal<SnapshotOptions, { types?: boolean | undefined }>>()
assertType<Equal<TypeDefs, Readonly<Record<string, TypeDef>>>>()
assertType<Equal<TypeDef, readonly string[] | (new (...args: never[]) => object)>>()
assertType<Equal<AddPatch, { op: "add", path: string, value: unknown }>>()
assertType<Equal<ReplacePatch, { op: "replace", path: string, value: unknown, oldValue?: unknown }>>()
assertType<Equal<RemovePatch, { op: "remove", path: string, oldValue?: unknown }>>()
assertType<Equal<JsonPatch, AddPatch | ReplacePatch | RemovePatch>>()
assertType<Equal<JsonPatchOp, "add" | "replace" | "remove">>()
assertType<Equal<BinaryInput, Uint8Array | Int8Array | Uint8ClampedArray | ArrayBufferLike | DataView>>()
assertType<Equal<PatchpackErrorCode, "MALFORMED" | "OUT_OF_SYNC" | "BAD_PATH" | "POISONED" | "LIMIT" | "INVALID_OPTION" | "UNSUPPORTED" | "REENTRANT">>()

// the private members (untyped in the declarations) keep the classes nominal: a subclass cannot redeclare one, and an
// object of the public shape is not a PatchEncoder
// @ts-expect-error TS2415: `nodes` is private in PatchEncoder
class Colliding extends PatchEncoder { public nodes: string[] = [] }
// @ts-expect-error not a PatchEncoder: its private members are missing
const fake: PatchEncoder = { stats: enc.stats, reset: enc.reset, snapshot: enc.snapshot, encode: enc.encode, encodeValue: enc.encodeValue }
void Colliding
void fake

const stats: CodecStats = dec.stats
try {
  dec.decode(new Uint8Array(0))
} catch (e) {
  if (e instanceof PatchpackError) { const code: PatchpackErrorCode = e.code; void code }
}
void users
void stats


// Prepared capabilities cannot be fabricated or substituted for one another.
const preparedObject = enc.prepareObject("/users/0")!
const preparedField = enc.prepareObjectField(preparedObject, "age")!
enc.encodePrepared([{ field: preparedField, value: true }, { op: "replace", path: "/p/x", value: 2 }])
// @ts-expect-error an object handle is not an address for a field
enc.encodePrepared([{ field: preparedObject, value: 2 }])
// @ts-expect-error prepared replacements require a scalar
enc.encodePrepared([{ field: preparedField, value: {} }])
// @ts-expect-error a field handle is not interchangeable with an object handle
enc.prepareObjectField(preparedField, "age")
dec.applyBound(input, (target, key) => {
  assertType<Equal<typeof target, object>>()
  assertType<Equal<typeof key, string | number>>()
})

const addresses = new WeakMap<object, PatchLocation>()
const bind: LocationListener = (value, address) => { addresses.set(value, address) }
enc.bindState(state, bind)
const batch = enc.beginBatch()
batch.replaceAt(enc.location("/p"), 0, 123)
batch.replaceAt(addresses.get(state.p)!, 0, 123)
assertType<Equal<ReturnType<PatchBatch["finish"]>, Uint8Array<ArrayBuffer>>>()
// @ts-expect-error a raw numeric ID cannot stand in for a live location
batch.removeAt(1, "x")
// @ts-expect-error the location brand is private
batch.addAt({index: 1, fields: undefined}, "x", 5)
