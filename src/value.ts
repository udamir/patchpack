import { PatchEncoder } from "./encoder"
import { PatchDecoder } from "./decoder"
import { TypeRegistry } from "./schema/registry"
import { optionsObject, stringsOption, VALUE_OPTIONS } from "./options"
import type { ValueOptions, BinaryInput } from "./types"

// One pair of codecs per options object: reuse the same options object across calls (a fresh one costs new codecs).

/**
 * what one options object gives, read once at its first use (by encodeValue or decodeValue): the types and strings
 * as they were then, shared by its encoder and decoder, which are created on first use
 */
interface ValueCodecs {
  readonly registry: TypeRegistry
  readonly options: ValueOptions
  encoder: PatchEncoder | undefined
  decoder: PatchDecoder | undefined
}

let none: ValueCodecs | undefined
const byOptions = new WeakMap<ValueOptions, ValueCodecs>()

/** reads the options (each once): `types` into a registry, `strings` into a copy; the codecs check them */
const read = (options: ValueOptions | undefined): ValueCodecs => {
  const o = optionsObject(options, VALUE_OPTIONS)
  const registry = TypeRegistry.from(o["types"])
  return { registry, options: { strings: stringsOption(o["strings"]) }, encoder: undefined, decoder: undefined }
}

/** the codecs of these options */
const codecsFor = (options: ValueOptions | undefined): ValueCodecs => {
  if (options === undefined) { return none ?? (none = read(undefined)) }
  let codecs = byOptions.get(options)
  if (codecs === undefined) {
    codecs = read(options)
    byOptions.set(options, codecs)
  }
  return codecs
}

/** encodes a value without a session (declared types and strings apply; no node ids, no key table) */
export const encodeValue = (value: unknown, options?: ValueOptions): Uint8Array<ArrayBuffer> => {
  const c = codecsFor(options)
  return (c.encoder ?? (c.encoder = new PatchEncoder(c.options, c.registry))).encodeValue(value)
}

/**
 * decodes bytes written by `encodeValue` with the same declared types and strings; `T` is not checked. Called while
 * the options' decoder runs (from a setter on Object.prototype that its call runs), it decodes with a new one.
 */
export const decodeValue = <T = unknown>(bytes: BinaryInput, options?: ValueOptions): T => {
  const c = codecsFor(options)
  let d = c.decoder ?? (c.decoder = new PatchDecoder(c.options, c.registry))
  if (d.busy) { d = new PatchDecoder(c.options, c.registry) }
  return d.decodeValue<T>(bytes)
}
