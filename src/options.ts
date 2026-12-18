import { MAX_OPTION_VALUE } from "./limits"
import { codegenAvailable } from "./codegen"
import { fail } from "./errors"
import { textDecoder, textEncoder, wellFormed } from "./codec/utf8"

// Validation of constructor options, shared by the encoder and the decoder.

const invalid = (name: string, value: unknown, expected: string): never =>
  fail("INVALID_OPTION", `Invalid option ${name}: ${typeof value === "string" ? JSON.stringify(value) : String(value)} (${expected} expected)`)

/** @internal option names of each options type (a misspelled name is an error, not a silent default) */
export const VALUE_OPTIONS: readonly string[] = ["types", "strings"]
export const DECODER_OPTIONS: readonly string[] = [...VALUE_OPTIONS, "codegen"]
export const ENCODER_OPTIONS: readonly string[] = [...DECODER_OPTIONS, "maxKeys", "maxArrayLength", "sessionCheck"]
const SNAPSHOT_OPTIONS: readonly string[] = ["types"]

/**
 * @internal the options as a new object (without a prototype) of the own enumerable string keys of `options`, each
 * read once, which must all be in `names`; inherited properties are neither read nor checked (as in object spread)
 */
export const optionsObject = (options: unknown, names: readonly string[]): Record<string, unknown> => {
  const out = Object.create(null) as Record<string, unknown>
  if (options === undefined) { return out }
  if (typeof options !== "object" || options === null) { return fail("INVALID_OPTION", "Invalid options: an object expected") }
  for (const key of Object.keys(options)) {
    if (!names.includes(key)) {
      fail("INVALID_OPTION", `Invalid options: unknown option ${JSON.stringify(key)} (${names.join(", ")} expected)`)
    }
    out[key] = (options as Record<string, unknown>)[key]
  }
  return out
}

/**
 * @internal the items of an array as a new plain array, each read once by index (a hole is undefined): what is
 * validated is what is kept, whatever getters or `Symbol.species` the caller's array has
 */
export const copyArray = (value: readonly unknown[]): unknown[] => {
  const n = value.length
  const out = new Array<unknown>(n)
  for (let i = 0; i < n; i++) { out[i] = value[i] }
  return out
}

/** @internal `types` of reset / snapshot options: true unless false */
export const snapshotTypes = (options: unknown): boolean => {
  if (options === undefined) { return true }
  const types = optionsObject(options, SNAPSHOT_OPTIONS)["types"]
  if (types !== undefined && typeof types !== "boolean") { invalid("types", types, "true or false") }
  return types !== false
}

/** @internal an option that is a count: an integer in [0, 2^32) */
export const countOption = (name: string, value: unknown, fallback: number): number => {
  if (value === undefined) { return fallback }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= MAX_OPTION_VALUE) {
    return invalid(name, value, "an integer from 0 to 2^32 - 1")
  }
  return value
}

/** @internal a boolean option, false by default */
export const boolOption = (name: string, value: unknown): boolean => {
  if (value !== undefined && typeof value !== "boolean") { invalid(name, value, "true or false") }
  return value === true
}

/** @internal `codegen`: true, false or "auto" (default); true where `new Function` is blocked is an error */
export const codegenOption = (value: unknown): boolean => {
  if (value === false) { return false }
  if (value === undefined || value === "auto") { return codegenAvailable() }
  if (value !== true) { invalid("codegen", value, "true, false or \"auto\"") }
  if (!codegenAvailable()) {
    fail("INVALID_OPTION", "Invalid option codegen: true, but code generation is blocked here (new Function is not allowed, e.g. by a Content Security Policy); use \"auto\" or false")
  }
  return true
}

/** @internal `strings`: an array of strings, copied first (each item read once), then checked */
export const stringsOption = (value: unknown): string[] => {
  if (value === undefined) { return [] }
  const strings = Array.isArray(value) ? copyArray(value) : null
  if (strings === null || !strings.every(isString)) {
    return fail("INVALID_OPTION", "Invalid option strings: an array of strings expected")
  }
  return strings.map((s) => wellFormed(s) ? s : textDecoder.decode(textEncoder.encode(s)))
}

const isString = (s: unknown): s is string => typeof s === "string"
