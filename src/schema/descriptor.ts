import { escapeKey } from "./pointer"
import { MAX_CACHED_PER_TABLE, MAX_CACHED_PER_PEER_TABLE, MAX_CACHED_FOR_PEERS, MAX_COMPILED_PROPS } from "../limits"
import type { CreateFn, VerifyFn, DecodeFn, CodeBudget } from "../codegen"

/** @internal */
export class TypeInfo {
  public readonly index: number
  public readonly name: string
  public readonly props: readonly string[]
  /**
   * never compiled: a prop named "__proto__" (a generated literal would set the prototype), more than
   * MAX_COMPILED_PROPS props, in a table a peer sent: props longer than MAX_COMPILED_PEER_JSON as JSON, no room for its
   * code (shared cache full, table budget spent), or code generation failed
   */
  public interpreted: boolean
  /** a prop is named "toJSON": an instance of the class whose toJSON is a function is encoded as its result */
  public readonly json: boolean
  // generated functions (codegen), created after COMPILE_AFTER interpreted uses
  public create: CreateFn | null
  public verify: VerifyFn | null
  public decode: DecodeFn | null
  public uses: number
  /** the decoder call (decoder.ts) in which no prop was found to be a name of Object.prototype, -1: none yet */
  public plainAt: number
  /** generated functions this type's table may still add to the shared cache */
  public readonly budget: CodeBudget
  // derived lazily: construction stays as cheap as reading the props
  private _fields?: Readonly<Record<string, number>>
  public get fields (): Readonly<Record<string, number>> {
    if (!this._fields) {
      const fields: Record<string, number> = Object.create(null)
      for (let i = 0; i < this.props.length; i++) { fields[this.props[i]!] = i }
      this._fields = Object.freeze(fields)
    }
    return this._fields
  }

  private _esc: string[] | null
  private _index: Map<string, number> | null

  constructor (index: number, name: string, props: readonly string[], budget: CodeBudget) {
    this.index = index
    this.name = name
    this.props = props
    this.interpreted = props.length > MAX_COMPILED_PROPS || props.indexOf("__proto__") >= 0
    this.json = props.indexOf("toJSON") >= 0
    this.create = null
    this.verify = null
    this.decode = null
    this.uses = 0
    this.plainAt = -1
    this.budget = budget
    this._esc = null
    this._index = null
  }

  /** props escaped as JSON pointer segments */
  public get esc (): readonly string[] {
    return this._esc ?? (this._esc = this.props.map(escapeKey))
  }

  public get propIndex (): Map<string, number> {
    return this._index ?? (this._index = new Map(this.props.map((p, i) => [p, i])))
  }
}

/** what all the type tables sent by peers may still add to the shared cache, process-wide */
const PEER_BUDGET: CodeBudget = { left: MAX_CACHED_FOR_PEERS, shared: null }

/** a fresh code budget for a declared type table */
export const newBudget = (): CodeBudget => ({ left: MAX_CACHED_PER_TABLE, shared: null })

/** @internal a fresh code budget for a type table sent by a peer: small, and part of one budget for all of them */
export const newPeerBudget = (): CodeBudget => ({ left: MAX_CACHED_PER_PEER_TABLE, shared: PEER_BUDGET })
