import { OP_ADD, OP_REMOVE } from "../codec/tags"
import { define } from "../codec/properties"

export type BoundChangeListener = (target: object, key: string | number) => void

export interface BoundChanges {
  targets: object[]
  keys: (string | number)[]
}

export const recordBoundChange = (changes: BoundChanges | undefined, target: object, key: string | number): void => {
  if (changes) {
    changes.targets.push(target)
    changes.keys.push(key)
  }
}

export const notifyBoundChanges = (changes: BoundChanges, listener: BoundChangeListener): void => {
  let firstError: { value: unknown } | undefined
  for (let i = 0; i < changes.targets.length; i++) {
    try { listener(changes.targets[i]!, changes.keys[i]!) }
    catch (value) { firstError ??= { value } }
  }
  if (firstError) { throw firstError.value }
}

export function writeBound (target: object, key: string | number, op: number, value: unknown, changes?: BoundChanges): void {
  if (typeof key === "number") {
    const array = target as unknown[]
    if (op === OP_ADD) { array.splice(key, 0, value) }
    else if (op === OP_REMOVE) { array.splice(key, 1) }
    else { array[key] = value }
  } else if (op === OP_REMOVE || value === undefined) {
    delete (target as Record<string, unknown>)[key]
  } else if (op === OP_ADD) {
    // A decoded container has ordinary own properties. Preserve descriptor
    // semantics for existing or inherited keys, including "__proto__".
    if (key in target) { define(target, key, value) }
    else { (target as Record<string, unknown>)[key] = value }
  } else {
    // The decoder owns the replica, and this replace targets an existing own data property.
    (target as Record<string, unknown>)[key] = value
  }
  recordBoundChange(changes, target, key)
}
