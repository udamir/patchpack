import { fail } from "../errors"
import type { JsonPatch, PatchBatch, PatchLocation } from "../types"
import { OP_ADD, OP_REMOVE, OP_REPLACE } from "./tags"

/** @internal Parallel queues avoid allocating a patch object per scalar write.
 * A negative opcode carries a regular JSON Patch in the value column. */
export function createBatch (flush: (
  ops: number[], locations: (PatchLocation | undefined)[], keys: (string | number)[],
  values: unknown[], old: unknown[]
) => Uint8Array<ArrayBuffer>): PatchBatch {
  const ops: number[] = []
  const locations: (PatchLocation | undefined)[] = []
  const keys: (string | number)[] = []
  const values: unknown[] = []
  const old: unknown[] = []
  let busy = false
  function guard (): void {
    if (busy) { fail("REENTRANT", "Cannot change a batch while finishing it") }
  }
  function push (op: number, location: PatchLocation | undefined, key: string | number, value: unknown, previous?: unknown): void {
    guard()
    ops.push(op)
    locations.push(location)
    keys.push(key)
    values.push(value)
    old.push(previous)
  }
  function clear (): void {
    guard()
    ops.length = locations.length = keys.length = values.length = old.length = 0
  }
  return {
    get length () { return ops.length },
    addAt: (loc, key, value) => push(OP_ADD, loc, key, value),
    replaceAt: (loc, key, value, previous) => push(OP_REPLACE, loc, key, value, previous),
    removeAt: (loc, key, previous) => push(OP_REMOVE, loc, key, undefined, previous),
    patch: (patch: JsonPatch) => push(-1, undefined, 0, patch),
    clear,
    finish: () => {
      guard()
      busy = true
      try { return flush(ops, locations, keys, values, old) }
      finally { busy = false; clear() }
    },
  }
}
