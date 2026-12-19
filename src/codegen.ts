import type { TypeInfo } from "./schema/descriptor"
import type { Writer } from "./codec/writer"
import { MAX_CACHED, MAX_COMPILED_PEER_JSON } from "./limits"

// Generated per-type functions: every prop gets its own monomorphic property load (encode) and decoded objects
// come from one object literal per type (decode). Names are embedded with JSON.stringify, so a name sent by a
// peer cannot inject code. A type is compiled after COMPILE_AFTER interpreted uses, so one-off types (a hostile
// type table) cost nothing, and a type table generates at most its budget (smaller for a table a peer sent, and all
// the tables peers sent share one budget, so that declared types always keep room in the shared cache). Some
// types stay interpreted (`TypeInfo.interpreted`): a "__proto__" prop (a literal would set the prototype), more
// than MAX_COMPILED_PROPS props, a peer's type whose props are longer than MAX_COMPILED_PEER_JSON as JSON (the code
// and its cache key keep them for the life of the process), no room left (the shared cache is full or the
// table's budget is spent), or a failed generation (code generation blocked after the codec was created): the
// interpreted code gives the same bytes, values and errors.

/** what generated encoder code calls back */
interface EncoderHooks {
  /** allocates a typed node and writes its header; returns the node id */
  typedNode (w: Writer, v: object, ti: number, props: number, parent: number, pos: number): number
  string (w: Writer, s: string): void
  /** create mode: a typed prop that is not a string or non-null object (an undefined-like one is marked absent) */
  propPrim (w: Writer, v: unknown, id: number, pos: number): void
  create (w: Writer, v: object, parent: number, pos: number): void
  verify (w: Writer, v: object, id: number, parent: number, pos: number): void
  /** verify mode: a value that is not an object, against the kid at its position */
  verifyPrim (w: Writer, v: unknown, kid: number, parent: number, pos: number): void
  mismatch (parent: number, pos: number): never
}

/** what generated decoder code calls back */
interface DecoderHooks {
  readValue (parent: number, pos: number): unknown
  absent (id: number, pos: number): void
  /** whether no prop of the node's type is a name of Object.prototype (assignments then make the props own) */
  plain (id: number): boolean
  /** an object with absent props (undefined values), from the values of its props in type order */
  partial (id: number, values: unknown[]): object
}

/** @internal encoder, create mode */
export type CreateFn = (e: EncoderHooks, w: Writer, v: object, parent: number, pos: number) => void
/** @internal encoder, verify mode */
export type VerifyFn = (e: EncoderHooks, w: Writer, v: object, id: number, kids: number[] | null) => void
/** @internal decoder */
export type DecodeFn = (d: DecoderHooks, id: number) => object

/** @internal generated functions one type table may still add to the shared cache */
export interface CodeBudget {
  left: number
  /** a budget shared with other tables that this one also spends (every table a peer sent), or null */
  readonly shared: CodeBudget | null
}

type FunctionFactory = (...args: string[]) => Function

let factory: FunctionFactory = Function
let available: boolean | undefined

/** @internal test hook: replaces the function constructor used for generated code (undefined: `Function`) */
export const setFunctionFactory = (f: FunctionFactory | undefined): void => {
  factory = f ?? Function
  available = undefined
}

/** @internal whether `new Function` works here (not under a CSP without 'unsafe-eval', on some edge runtimes) */
export const codegenAvailable = (): boolean => {
  if (available === undefined) {
    try {
      available = factory("return 1")() === 1
    } catch {
      available = false
    }
  }
  return available
}

const q = (name: string): string => JSON.stringify(name)

// Generated code depends only on the type index and props, so functions are shared by every encoder and
// decoder of the process: short-lived instances (a client per connection) reuse code that is already optimized.
// One type table may fill only part of the cache, and the tables sent by peers together only part of it.
const cache = new Map<string, unknown>()

/**
 * A generated function, or null: the type then stays interpreted. A function that is not in the cache is
 * generated only while the cache and the type table's budget have room (so a hostile table costs at most its
 * budget in code generation), and when generation works.
 */
const cached = <F>(key: string, type: TypeInfo, name: string, params: string, lines: () => string[]): F | null => {
  let f = cache.get(key) as F | undefined
  if (f === undefined) {
    const budget = type.budget
    if (cache.size >= MAX_CACHED || budget.left <= 0 || budget.shared !== null && budget.shared.left <= 0) {
      type.interpreted = true
      return null
    }
    try {
      f = factory(`return function ${name}(${params}) {\n${lines().join("\n")}\n}`)() as F
    } catch {
      type.interpreted = true
      return null
    }
    cache.set(key, f)
    budget.left--
    if (budget.shared !== null) { budget.shared.left-- }
  }
  return f
}

/** @internal */
export const compileCreate = (type: TypeInfo): CreateFn | null => cached(`c${type.index}:${JSON.stringify(type.props)}`, type, "create", "e, w, v, parent, pos", () => {
  const lines = [`const id = e.typedNode(w, v, ${type.index}, ${type.props.length}, parent, pos)`, "let x"]
  type.props.forEach((p, i) => {
    lines.push(`x = v[${q(p)}]`)
    lines.push(`if (typeof x === "string") e.string(w, x); else if (typeof x === "number") w.num(x);`
      + ` else if (typeof x === "object" && x !== null) e.create(w, x, id, ${i}); else e.propPrim(w, x, id, ${i})`)
  })
  return lines
})

/** @internal */
export const compileVerify = (type: TypeInfo): VerifyFn | null => cached(`v${type.index}:${JSON.stringify(type.props)}`, type, "verify", "e, w, v, id, kids", () => {
  const lines = [`w.typed(${type.index})`, "let x"]
  type.props.forEach((p, i) => {
    lines.push(`x = v[${q(p)}]`)
    // strings and numbers inline: a present prop (kid -1) without node
    lines.push(`if (typeof x === "string") { if (kids !== null && kids[${i}] !== -1) e.mismatch(id, ${i}); e.string(w, x) }`
      + ` else if (typeof x === "number") { if (kids !== null && kids[${i}] !== -1) e.mismatch(id, ${i}); w.num(x) }`
      + ` else if (typeof x === "object" && x !== null) e.verify(w, x, kids === null ? -1 : kids[${i}], id, ${i});`
      + ` else e.verifyPrim(w, x, kids === null ? -1 : kids[${i}], id, ${i})`)
  })
  return lines
})

/**
 * @internal one literal when every prop is present (a literal defines its props, whatever Object.prototype has), else
 * props in type order by assignment, which makes them own while no prop is a name of Object.prototype (`plain`);
 * otherwise the interpreted decoder builds the object (`partial`), as it does for a type that is not compiled
 */
export const compileDecode = (type: TypeInfo): DecodeFn | null => {
  const json = JSON.stringify(type.props)
  // a peer's table (its budget is part of the shared one): its names would stay in the code for the process's life
  if (type.budget.shared !== null && json.length > MAX_COMPILED_PEER_JSON) {
    type.interpreted = true
    return null
  }
  return cached(`d:${json}`, type, "decode", "d, id", () => decodeLines(type.props))
}

const decodeLines = (props: readonly string[]): string[] => {
  const vars = props.map((_, i) => `a${i}`)
  const lines = props.map((_, i) => `const a${i} = d.readValue(id, ${i})`)
  if (props.length) {
    lines.push(`if (${vars.map((a) => `${a} !== undefined`).join(" && ")}) return {${props.map((p, i) => `${q(p)}: a${i}`).join(", ")}}`)
  }
  lines.push(`if (!d.plain(id)) return d.partial(id, [${vars.join(", ")}])`)
  lines.push("const o = {}")
  props.forEach((p, i) => {
    lines.push(`if (a${i} !== undefined) o[${q(p)}] = a${i}; else d.absent(id, ${i})`)
  })
  lines.push("return o")
  return lines
}

/** @internal (exported for tests) number of generated functions in the shared cache */
export const cachedFunctions = (): number => cache.size
