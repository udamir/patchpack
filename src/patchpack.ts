import { PatchEncoder } from "./encoder"
import { PatchDecoder } from "./decoder"
import { TypeRegistry } from "./schema/registry"
import { encodeValue, decodeValue } from "./value"
import { fail, PatchpackError } from "./errors"
import type { JsonPatch, TypeDefs, BinaryInput } from "./types"

/**
 * @deprecated 0.4-style wrapper over `PatchEncoder` and `PatchDecoder`, kept for existing callers.
 * The first `encodeState` starts the session (`reset`); later calls are snapshots of the session, or a new
 * session when the state no longer matches it (as 0.4 updated its schema).
 */
export class PatchPack {
  private readonly registry: TypeRegistry
  private encoder: PatchEncoder | null
  private decoder: PatchDecoder | null
  /** session-less codecs of `encode` / `decode` */
  private valueEncoder: PatchEncoder | null
  private valueDecoder: PatchDecoder | null

  constructor (types?: TypeDefs) {
    // the types are checked by the first codec (validate() would make construction 2-3 times slower)
    this.registry = TypeRegistry.from(types)
    this.encoder = null
    this.decoder = null
    this.valueEncoder = null
    this.valueDecoder = null
  }

  /**
   * The first call starts a session (`reset`). Later calls return a snapshot of the session (`snapshot`); when
   * the state no longer matches it (or an earlier error poisoned the encoder), `updateSchema` (default true)
   * starts a new session from the state instead (`reset`: clients must decode this snapshot before its patches),
   * and `updateSchema: false` throws.
   */
  public encodeState (state: unknown, includeTypes = true, updateSchema = true): Uint8Array<ArrayBuffer> {
    // truthy as in 0.4 (a SnapshotOptions `types` must be a boolean)
    const options = { types: Boolean(includeTypes) }
    if (this.encoder === null) {
      this.encoder = new PatchEncoder({}, this.registry)
      return this.encoder.reset(state, options)
    }
    if (!updateSchema) { return this.encoder.snapshot(state, options) }
    try {
      return this.encoder.snapshot(state, options)
    } catch (e) {
      if (!(e instanceof PatchpackError) || e.code !== "OUT_OF_SYNC" && e.code !== "POISONED" && e.code !== "LIMIT") { throw e }
      return this.encoder.reset(state, options)
    }
  }

  /** `T` is not checked (the state is whatever the encoder sent) */
  public decodeState<T = unknown> (buffer: BinaryInput): T {
    return this.client().decodeState<T>(buffer)
  }

  /** `updateSchema` is ignored: the schema always follows the patches */
  public encodePatch (patch: JsonPatch, updateSchema?: boolean): Uint8Array<ArrayBuffer>
  public encodePatch (patch: JsonPatch, _updateSchema?: boolean): Uint8Array<ArrayBuffer> {
    if (this.encoder === null) { fail("POISONED", "Cannot encode patch: no session (call encodeState(state) first)") }
    return this.encoder.encode(patch)
  }

  public decodePatch (buffer: BinaryInput): JsonPatch {
    return this.client().decodeOne(buffer)
  }

  /** a value without a session (as `encodeValue`), with this instance's types */
  public encode (value: unknown): Uint8Array<ArrayBuffer> {
    return (this.valueEncoder ?? (this.valueEncoder = new PatchEncoder({}, this.registry))).encodeValue(value)
  }

  /** a value (as `decodeValue`); called while this instance decodes a value (from a setter), with a new decoder */
  public decode (buffer: BinaryInput): unknown {
    let d = this.valueDecoder ?? (this.valueDecoder = new PatchDecoder({}, this.registry))
    if (d.busy) { d = new PatchDecoder({}, this.registry) }
    return d.decodeValue(buffer)
  }

  /** a value without a session and without types (as `encodeValue`) */
  public static encode (value: unknown): Uint8Array<ArrayBuffer> {
    return encodeValue(value)
  }

  public static decode (buffer: BinaryInput): unknown {
    return decodeValue(buffer)
  }

  private client (): PatchDecoder {
    return this.decoder ?? (this.decoder = new PatchDecoder({}, this.registry))
  }
}
