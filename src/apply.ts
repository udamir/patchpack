import { fail } from "./errors"
import { parseIndex } from "./path"
import { unescapeKey } from "./schema/pointer"
import type { JsonPatch } from "./types"

const hasOwn = Object.prototype.hasOwnProperty

const badPath = (path: string): never => fail("BAD_PATH", `Cannot apply decoded patch: invalid target ${path}`)

/**
 * Applies patches returned by PatchDecoder to a state from decodeState, in order and in place.
 * Undefined removes an object property and remains an item in an array.
 */
export const applyDecodedPatches = (state: unknown, patches: readonly JsonPatch[]): void => {
  let descriptor: PropertyDescriptor | undefined
  for (const patch of patches) {
    const { path, op } = patch
    if (!path.startsWith("/")) { badPath(path) }
    let node = state
    let start = 1
    for (let end = path.indexOf("/", start); end !== -1; end = path.indexOf("/", start)) {
      const key = unescapeKey(path.slice(start, end))
      if (key === undefined || node === null || typeof node !== "object" || !hasOwn.call(node, key)) {
        return badPath(path)
      }
      node = (node as Record<string, unknown>)[key]
      start = end + 1
    }

    const key = unescapeKey(path.slice(start))
    if (key === undefined || node === null || typeof node !== "object") { return badPath(path) }
    if (Array.isArray(node)) {
      const index = parseIndex(key, 0, key.length)
      if (index < 0 || index > node.length || index === node.length && op !== "add") { badPath(path) }
      if (op === "add") {
        node.splice(index, 0, patch.value)
      } else if (op === "remove") {
        node.splice(index, 1)
      } else {
        node[index] = patch.value
      }
      continue
    }

    const record = node as Record<string, unknown>
    if (op !== "add" && !hasOwn.call(record, key)) { badPath(path) }
    if (op === "remove" || patch.value === undefined) {
      delete record[key]
    } else {
      descriptor ??= { __proto__: null, value: undefined, enumerable: true, writable: true, configurable: true } as PropertyDescriptor
      descriptor.value = patch.value
      Object.defineProperty(record, key, descriptor)
    }
  }
}
