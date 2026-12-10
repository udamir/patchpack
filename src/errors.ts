/**
 * What went wrong:
 * - `MALFORMED`: the bytes are not a valid message (cut short, corrupted, or not from patchpack), or the input is
 *   not bytes at all (not a `BinaryInput`, or a detached buffer);
 * - `OUT_OF_SYNC`: the message or state does not match the schema (another session, other declared types, a
 *   snapshot state that diverged from the encoded patches);
 * - `BAD_PATH`: a patch path that does not exist in the state, or an op the path does not allow;
 * - `POISONED`: an earlier error left the codec half-updated, or there is no session yet (encode before reset, decode
 *   before a snapshot): reset the encoder or send the decoder a snapshot;
 * - `LIMIT`: a size or nesting limit was exceeded;
 * - `INVALID_OPTION`: an option is invalid or has an unknown name (constructor, `reset`, `snapshot`, value options);
 * - `UNSUPPORTED`: a value or op that cannot be encoded;
 * - `REENTRANT`: `reset`, `snapshot` or `encode` was called while one of them or `encodeValue` runs on the same encoder
 *   (from code that runs during encoding: a `toJSON`, a getter or a Proxy trap), or `decodeState`, `decode` or
 *   `decodeValue` while one of them runs on the same decoder (from a setter on `Object.prototype` that a decoded map
 *   key's assignment calls).
 */
export type PatchpackErrorCode =
  | "MALFORMED"
  | "OUT_OF_SYNC"
  | "BAD_PATH"
  | "POISONED"
  | "LIMIT"
  | "INVALID_OPTION"
  | "UNSUPPORTED"
  | "REENTRANT"

/** every error thrown by patchpack; `code` tells what to do about it */
export class PatchpackError extends Error {
  public readonly code: PatchpackErrorCode

  constructor (code: PatchpackErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

// `name` lives on the prototype, defined once (as Error.prototype has it): an assignment in the constructor would
// throw a TypeError instead of the error when Error.prototype is frozen (`--frozen-intrinsics`, SES `lockdown()`); the
// descriptor has no prototype, so that a `get` or `set` on Object.prototype does not make it an accessor descriptor
Object.defineProperty(PatchpackError.prototype, "name", { __proto__: null, value: "PatchpackError", writable: true, configurable: true } as PropertyDescriptor)

/** @internal */
export function fail (code: PatchpackErrorCode, message: string): never {
  throw new PatchpackError(code, message)
}

/** @internal `what`: state, patch or value; `offset`: the byte where decoding stopped */
export function malformed (what: string, offset: number): never {
  throw new PatchpackError("MALFORMED", `Cannot decode ${what}: malformed message (at byte ${offset})`)
}

/** @internal hint for decoder errors that need a new snapshot */
export const RESYNC = "decoder out of sync, request a new snapshot"
