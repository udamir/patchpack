import { expectTypeOf } from "vite-plus/test"

import {
  PatchEncoder, PatchDecoder, PatchPack, PatchpackError, applyDecodedPatches, encodeValue, decodeValue,
  type JsonPatch, type JsonPatchOp, type AddPatch, type ReplacePatch, type RemovePatch, type BinaryInput,
  type EncoderOptions, type DecoderOptions, type ValueOptions, type SnapshotOptions, type CodecStats,
  type TypeDef, type TypeDefs, type PatchpackErrorCode,
} from "../src/index"

// The public types, checked at compile time by `pnpm typecheck` (this file is not run). The CI also type-checks a
// consumer of the packed package with the oldest supported TypeScript (tests/consumer).

const enc = new PatchEncoder()
const dec = new PatchDecoder()

// encoders return Uint8Array<ArrayBuffer>: a BufferSource (ws.send, Blob, fetch bodies, crypto.subtle)
expectTypeOf(enc.reset({})).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(enc.snapshot({})).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(enc.encode([])).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(enc.encodeValue(1)).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(encodeValue(1)).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(new PatchPack().encodeState({})).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(new PatchPack().encodePatch({ op: "remove", path: "/a" })).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(PatchPack.encode(1)).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(enc.encodeValue(1)).toExtend<BufferSource>()
expectTypeOf(enc.encodeValue(1).buffer).toEqualTypeOf<ArrayBuffer>()

// what the decoders accept
expectTypeOf<Uint8Array>().toExtend<BinaryInput>()
expectTypeOf<Int8Array>().toExtend<BinaryInput>()
expectTypeOf<Uint8ClampedArray>().toExtend<BinaryInput>()
expectTypeOf<ArrayBuffer>().toExtend<BinaryInput>()
expectTypeOf<SharedArrayBuffer>().toExtend<BinaryInput>()
expectTypeOf<DataView>().toExtend<BinaryInput>()
expectTypeOf<Buffer>().toExtend<BinaryInput>()
expectTypeOf<Uint16Array>().not.toExtend<BinaryInput>()
expectTypeOf<string>().not.toExtend<BinaryInput>()
expectTypeOf(dec.decodeState).parameter(0).toEqualTypeOf<BinaryInput>()
expectTypeOf(dec.decode).parameter(0).toEqualTypeOf<BinaryInput>()
expectTypeOf(dec.decodeValue).parameter(0).toEqualTypeOf<BinaryInput>()
expectTypeOf(decodeValue).parameter(0).toEqualTypeOf<BinaryInput>()
expectTypeOf(PatchPack.decode).parameter(0).toEqualTypeOf<BinaryInput>()

// decoded values: unknown unless typed by the caller
expectTypeOf(dec.decodeState(new Uint8Array())).toEqualTypeOf<unknown>()
expectTypeOf(dec.decodeState<{ a: number }>(new Uint8Array())).toEqualTypeOf<{ a: number }>()
expectTypeOf(decodeValue<string>(new Uint8Array())).toEqualTypeOf<string>()
expectTypeOf(PatchPack.decode(new Uint8Array())).toEqualTypeOf<unknown>()

// patches: a union narrowed by op
expectTypeOf(dec.decode(new Uint8Array())).toEqualTypeOf<JsonPatch[]>()
expectTypeOf(applyDecodedPatches).toEqualTypeOf<(state: unknown, patches: readonly JsonPatch[]) => void>()
expectTypeOf<JsonPatch>().toEqualTypeOf<AddPatch | ReplacePatch | RemovePatch>()
expectTypeOf<JsonPatchOp>().toEqualTypeOf<"add" | "replace" | "remove">()
expectTypeOf<AddPatch>().not.toHaveProperty("oldValue")
expectTypeOf<RemovePatch>().not.toHaveProperty("value")
expectTypeOf<ReplacePatch["oldValue"]>().toEqualTypeOf<unknown>()
declare const patch: JsonPatch
if (patch.op !== "remove") { expectTypeOf(patch.value).toEqualTypeOf<unknown>() }
if (patch.op !== "add") { expectTypeOf(patch).toEqualTypeOf<ReplacePatch | RemovePatch>() }
expectTypeOf(enc.encode).parameter(0).toEqualTypeOf<JsonPatch | readonly JsonPatch[]>()
// @ts-expect-error a move is not a JsonPatch
enc.encode({ op: "move", from: "/a", path: "/b" })

// options: every name optional, undefined allowed (exactOptionalPropertyTypes)
expectTypeOf<EncoderOptions>().toEqualTypeOf<{
  types?: TypeDefs | undefined
  strings?: readonly string[] | undefined
  codegen?: boolean | "auto" | undefined
  maxKeys?: number | undefined
  maxArrayLength?: number | undefined
  sessionCheck?: boolean | undefined
}>()
expectTypeOf<DecoderOptions>().toEqualTypeOf<{ types?: TypeDefs | undefined, strings?: readonly string[] | undefined, codegen?: boolean | "auto" | undefined }>()
expectTypeOf<ValueOptions>().toEqualTypeOf<{ types?: TypeDefs | undefined, strings?: readonly string[] | undefined }>()
expectTypeOf<SnapshotOptions>().toEqualTypeOf<{ types?: boolean | undefined }>()
class Point { public x = 0 }
class Needs { constructor (public a: number) {} }
expectTypeOf<[typeof Point, typeof Needs, readonly ["a"]]>().toExtend<TypeDef[]>()
expectTypeOf<{ P: typeof Point, U: string[] }>().toExtend<TypeDefs>()
// @ts-expect-error maxKeys is a number
void new PatchEncoder({ maxKeys: "1" })
// @ts-expect-error encoder-only options are not decoder options
void new PatchDecoder({ maxKeys: 1 })
// @ts-expect-error snapshot options are { types }
enc.reset({}, { strings: [] })

expectTypeOf(enc.stats).toEqualTypeOf<CodecStats>()
expectTypeOf<CodecStats>().toEqualTypeOf<{ nodes: number, freeIds: number, keys: number, types: number }>()
expectTypeOf<PatchpackError["code"]>().toEqualTypeOf<PatchpackErrorCode>()
expectTypeOf<PatchpackErrorCode>().toEqualTypeOf<"MALFORMED" | "OUT_OF_SYNC" | "BAD_PATH" | "POISONED" | "LIMIT" | "INVALID_OPTION" | "UNSUPPORTED" | "REENTRANT">()
expectTypeOf(dec.stats).toEqualTypeOf<CodecStats>()

// errors: an Error with a typed, read-only code
expectTypeOf<PatchpackError>().toExtend<Error>()
expectTypeOf(PatchpackError).constructorParameters.toEqualTypeOf<[code: PatchpackErrorCode, message: string]>()
expectTypeOf(new PatchpackError("LIMIT", "m").code).toEqualTypeOf<PatchpackErrorCode>()
// @ts-expect-error code is read-only
new PatchpackError("LIMIT", "m").code = "MALFORMED"
// @ts-expect-error not an error code
void new PatchpackError("NOPE", "m")

// the constructors' parameters (the public signature; the declarations leave out the internal one)
expectTypeOf<ConstructorParameters<typeof PatchEncoder>>().toEqualTypeOf<[options?: EncoderOptions | undefined]>()
expectTypeOf<ConstructorParameters<typeof PatchDecoder>>().toEqualTypeOf<[options?: DecoderOptions | undefined]>()

// values: any value in, unknown out unless typed by the caller
expectTypeOf(encodeValue).parameter(0).toEqualTypeOf<unknown>()
expectTypeOf(enc.encodeValue).parameter(0).toEqualTypeOf<unknown>()
expectTypeOf(PatchPack.encode).parameter(0).toEqualTypeOf<unknown>()
expectTypeOf(dec.decodeValue(new Uint8Array())).toEqualTypeOf<unknown>()
expectTypeOf(dec.decodeValue<{ a: number }>(new Uint8Array())).toEqualTypeOf<{ a: number }>()
expectTypeOf(decodeValue(new Uint8Array())).toEqualTypeOf<unknown>()

// stats is read-only
// @ts-expect-error stats has no setter
enc.stats = dec.stats
// @ts-expect-error stats has no setter
dec.stats = enc.stats

// the option parameters
expectTypeOf(encodeValue).parameter(1).toEqualTypeOf<ValueOptions | undefined>()
expectTypeOf(decodeValue).parameter(1).toEqualTypeOf<ValueOptions | undefined>()
expectTypeOf(enc.reset).parameter(1).toEqualTypeOf<SnapshotOptions | undefined>()
expectTypeOf(enc.snapshot).parameter(1).toEqualTypeOf<SnapshotOptions | undefined>()
expectTypeOf(new PatchEncoder({ types: { P: Point }, maxKeys: 0 })).toEqualTypeOf<PatchEncoder>()
expectTypeOf(new PatchDecoder({ types: { P: Point }, codegen: "auto" })).toEqualTypeOf<PatchDecoder>()

// TypeScript 7 and Vitest normalize some optional tuples differently. Compare the raw types.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
const assertType = <T extends true>(): T | undefined => undefined

// the deprecated PatchPack wrapper
assertType<Equal<ConstructorParameters<typeof PatchPack>, [types?: TypeDefs | undefined]>>()
const pp = new PatchPack({ P: Point, U: ["name"] })
assertType<Equal<Parameters<typeof pp.encodeState>, [state: unknown, includeTypes?: boolean | undefined, updateSchema?: boolean | undefined]>>()
assertType<Equal<Parameters<typeof pp.encodePatch>, [patch: JsonPatch, updateSchema?: boolean | undefined]>>()
expectTypeOf(pp.decodeState(new Uint8Array())).toEqualTypeOf<unknown>()
expectTypeOf(pp.decodeState<{ a: number }>(new Uint8Array())).toEqualTypeOf<{ a: number }>()
expectTypeOf(pp.decodeState).parameter(0).toEqualTypeOf<BinaryInput>()
expectTypeOf(pp.decodePatch(new Uint8Array())).toEqualTypeOf<JsonPatch>()
expectTypeOf(pp.decodePatch).parameter(0).toEqualTypeOf<BinaryInput>()
expectTypeOf(pp.encode(1)).toEqualTypeOf<Uint8Array<ArrayBuffer>>()
expectTypeOf(pp.encode).parameter(0).toEqualTypeOf<unknown>()
expectTypeOf(pp.decode(new Uint8Array())).toEqualTypeOf<unknown>()
expectTypeOf(pp.decode).parameter(0).toEqualTypeOf<BinaryInput>()
// @ts-expect-error a move is not a JsonPatch
pp.encodePatch({ op: "move", from: "/a", path: "/b" })
