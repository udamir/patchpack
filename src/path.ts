import { NodeTable, TYPED_NODE, ARRAY_NODE, ABSENT } from "./schema/nodes"
import type { TypeInfo } from "./schema/descriptor"
import { unescapeKey } from "./schema/pointer"
import { SCAN_PROPS } from "./limits"
import { fail } from "./errors"

/** @internal where a patch path points: the parent node and the position in it */
export interface Resolved {
  parent: number
  /** prop index / map slot / array index; -1 = a new map key (`key`) */
  pos: number
  /** the new map key when `pos` is -1 */
  key: string
}

const SLASH = 47
const DASH = 45
/** most digits of an array index: 15 digits stay below 2^53, so the index is exact (any array is far shorter) */
const MAX_INDEX_DIGITS = 15

const notFound: (path: string) => never = (path) => fail("BAD_PATH", `Cannot encode patch: path not found: ${path}`)

/**
 * @internal
 * Resolves a JSON pointer (RFC 6901) against the schema into `out`. The target must exist, except for `add`,
 * which may name a new map key, an array index up to the length, or "-" (append). A typed prop always exists
 * for `add`; `replace` and `remove` need it present (not undefined), as a map value.
 */
export const resolvePath = (t: NodeTable, types: readonly TypeInfo[], path: string, add: boolean, out: Resolved): void => {
  if (path.charCodeAt(0) !== SLASH) {
    fail("BAD_PATH", `Cannot encode patch: a path must start with "/": ${path}`)
  }
  let node = t.root
  let p = 1
  const tilde = path.indexOf("~") >= 0
  for (;;) {
    let e = path.indexOf("/", p)
    const last = e < 0
    if (last) { e = path.length }
    const kind = t.kind[node]
    let pos: number
    if (kind === TYPED_NODE) {
      pos = propOf(types[t.type[node]!]!, path, p, e, tilde)
      if (pos < 0 || last && !add && t.kid(node, pos) === ABSENT) { notFound(path) }
    } else if (kind === ARRAY_NODE) {
      const size = t.size[node]!
      if (last && add && e - p === 1 && path.charCodeAt(p) === DASH) {
        pos = size
      } else {
        pos = parseIndex(path, p, e)
        if (pos < 0 || pos > size || pos === size && !(last && add)) {
          if (last) { fail("BAD_PATH", `Cannot encode patch: array index out of range: ${path}`) }
          notFound(path)
        }
      }
    } else {
      const key = tilde ? unescapeKey(path.slice(p, e)) : path.slice(p, e)
      pos = key === undefined ? -1 : t.slotOf(node, key)
      if (pos < 0) {
        if (!last || !add || key === undefined) { notFound(path) }
        out.key = key
      } else if (last && !add && t.kid(node, pos) === ABSENT) {
        notFound(path)
      }
    }
    if (last) {
      out.parent = node
      out.pos = pos
      return
    }
    node = t.kid(node, pos)
    if (node < 0) { notFound(path) }
    p = e + 1
  }
}

const propOf = (type: TypeInfo, path: string, p: number, e: number, tilde: boolean): number => {
  const props = type.props
  if (tilde || props.length > SCAN_PROPS) {
    const seg = tilde ? unescapeKey(path.slice(p, e)) : path.slice(p, e)
    const i = seg === undefined ? undefined : type.propIndex.get(seg)
    return i === undefined ? -1 : i
  }
  const len = e - p
  for (let i = 0; i < props.length; i++) {
    const q = props[i]!
    if (q.length === len && path.startsWith(q, p)) { return i }
  }
  return -1
}

/** @internal parses an array index segment: digits without leading zeros; -1 if invalid */
export const parseIndex = (path: string, p: number, e: number): number => {
  const n = e - p
  if (n === 0 || n > MAX_INDEX_DIGITS) { return -1 }
  let c = path.charCodeAt(p) - 48
  if (c < 0 || c > 9 || c === 0 && n > 1) { return -1 }
  let v = c
  for (let i = p + 1; i < e; i++) {
    c = path.charCodeAt(i) - 48
    if (c < 0 || c > 9) { return -1 }
    v = v * 10 + c
  }
  return v
}
