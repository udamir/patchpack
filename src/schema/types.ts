import { escapeKey } from "./pointer"
import { wellFormed } from "../codec/utf8"
import { MAX_TYPES, MAX_SHAPES, MAX_CACHED_PER_TABLE, MAX_CACHED_PER_PEER_TABLE, MAX_CACHED_FOR_PEERS, SCAN_PROPS, MAX_COMPILED_PROPS } from "../limits"
import { fail } from "../errors"
import { copyArray } from "../options"
import { TYPED_ARRAY_PROTO, SHARED_PROTO, isArrayBuffer, isSharedBuffer, isDate } from "../codec/binary"
import type { TypeDefs } from "../types"
import type { CreateFn, VerifyFn, DecodeFn, CodeBudget } from "../codegen"

/** classification of an object value (non-negative = typed, index of the type) */
export const K_MAP = -1
export const K_DATE = -2
export const K_BINARY = -3
/** encoded as the result of its toJSON() */
export const K_TOJSON = -4
/** internal: classified by its keys */
const K_SHAPE = -5
// Leaves (Date, binary) are decided per value with brand checks; a prototype only tells which check to make:
// an object that inherits from this realm's Date or binary prototypes must be one (else UNSUPPORTED), an object
// from another realm (its prototype chain does not end at this realm's Object.prototype) may be one.
const K_IS_DATE = -6
const K_IS_VIEW = -7
const K_IS_BUFFER = -8
const K_IS_SHARED = -9
const K_FOREIGN = -10
/**
 * a typed object whose prototype is not Object.prototype or null and whose for…in keys miss some props:
 * K_PARTIAL - type index (its props are read only when for…in lists them; see TypeRegistry)
 */
export const K_PARTIAL = -16

const objectTag = Object.prototype.toString
const hasOwn = Object.prototype.hasOwnProperty
const OBJECT_PROTO = Object.prototype

/** @internal an object's prototype */
export const protoOf = (v: object): object | null => Object.getPrototypeOf(v) as object | null

/** K_IS_* when the chain holds a Date or binary prototype of this realm, K_FOREIGN when it ends elsewhere, else K_SHAPE */
const builtinKind = (proto: object): number => {
  let last: object = proto
  for (let p: object | null = proto; p !== null; p = protoOf(p)) {
    if (p === Date.prototype) { return K_IS_DATE }
    if (p === TYPED_ARRAY_PROTO || p === DataView.prototype) { return K_IS_VIEW }
    if (p === ArrayBuffer.prototype) { return K_IS_BUFFER }
    if (p === SHARED_PROTO) { return K_IS_SHARED }
    last = p
  }
  return last === Object.prototype ? K_SHAPE : K_FOREIGN
}

/** K_DATE or K_BINARY by brand (any realm), else K_MAP */
const brandKind = (v: object): number => {
  if (ArrayBuffer.isView(v)) { return K_BINARY }
  switch (objectTag.call(v)) {
    case "[object Date]": return isDate(v) ? K_DATE : K_MAP
    case "[object ArrayBuffer]": return isArrayBuffer(v) ? K_BINARY : K_MAP
    case "[object SharedArrayBuffer]": return isSharedBuffer(v) ? K_BINARY : K_MAP
    default: return K_MAP
  }
}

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
const newBudget = (): CodeBudget => ({ left: MAX_CACHED_PER_TABLE, shared: null })

/** @internal a fresh code budget for a type table sent by a peer: small, and part of one budget for all of them */
export const newPeerBudget = (): CodeBudget => ({ left: MAX_CACHED_PER_PEER_TABLE, shared: PEER_BUDGET })

/**
 * @internal the value of a "__proto__" key or prop as for…in lists it: from the first object of the chain that has
 * such a property, when it is enumerable there (Object.prototype's accessor, which is not, gives undefined)
 */
export const protoKeyValue = (v: object): unknown => {
  for (let o: object | null = v; o !== null; o = protoOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, "__proto__")
    if (d !== undefined) { return d.enumerable === true ? (v as Record<string, unknown>)["__proto__"] : undefined }
  }
  return undefined
}

/**
 * @internal reads a typed prop by property access (an object whose prototype is Object.prototype or null, or one whose
 * for…in keys are all the props); "__proto__" as for…in lists it (never the prototype)
 */
export const readProp = (v: object, prop: string): unknown =>
  prop === "__proto__" ? protoKeyValue(v) : (v as Record<string, unknown>)[prop]

/**
 * @internal which props of a type for…in lists for an object (all its keys are props): the others are absent
 * (a prototype getter or a non-enumerable property by a prop's name is not read, as JSON.stringify does not)
 */
export const listedProps = (type: TypeInfo, v: object): boolean[] => {
  const listed = new Array<boolean>(type.props.length).fill(false)
  const index = type.propIndex
  for (const k in v) {
    const i = index.get(k)
    if (i !== undefined) { listed[i] = true }
  }
  return listed
}

/** the number of for…in keys */
const countKeys = (v: object): number => {
  let n = 0
  for (const _ in v) { n++ }
  return n
}

/**
 * The keys of an object as every encoding path takes them: for…in order, own and inherited enumerable keys (an
 * own-keys-only walk, as JSON.stringify does, measured 4-10% slower on states of plain objects). They differ only
 * for objects whose prototype chain has enumerable properties.
 */
const forInKeys = (v: object): string[] => {
  const keys: string[] = []
  for (const k in v) { keys.push(k) }
  return keys
}

/** the value of an own data property, read from its descriptor (no getter runs), else undefined */
const ownValue = (o: object, key: string): unknown => {
  const d = Object.getOwnPropertyDescriptor(o, key)
  return d !== undefined && hasOwn.call(d, "value") ? d.value : undefined
}

/**
 * whether an object is the Object.prototype of some realm (this one, an iframe's, a `vm` context's): this realm's, or
 * an object without a prototype whose own `constructor` is a function named "Object" whose `prototype` is the object,
 * and that has its own `hasOwnProperty` and `isPrototypeOf` methods (all read from descriptors: no getter runs). Only
 * this realm's can be told for certain; the others are recognized by what every realm's has, which a class prototype
 * (also one whose own prototype was set to null) does not have.
 */
const isObjectProto = (o: object): boolean => {
  if (o === OBJECT_PROTO) { return true }
  if (protoOf(o) !== null) { return false }
  const c = ownValue(o, "constructor")
  return typeof c === "function" && ownValue(c, "prototype") === o && ownValue(c, "name") === "Object" &&
    typeof ownValue(o, "hasOwnProperty") === "function" && typeof ownValue(o, "isPrototypeOf") === "function"
}

/**
 * @internal whether the object's toJSON (read once, as `f`) is a method that is called: a function, not an
 * Object.prototype's (of any realm)
 */
export const isToJSON = (v: object, f: unknown): boolean => {
  if (typeof f !== "function") { return false }
  // the object that has the property: a toJSON on an Object.prototype is never called (rare: only a function gets here)
  for (let o: object | null = v; o !== null; o = protoOf(o)) {
    if (hasOwn.call(o, "toJSON")) { return !isObjectProto(o) }
  }
  return true
}

/**
 * whether the instances of a prototype have a toJSON that is called: the first object of the chain from `proto` that
 * has the property is not an Object.prototype (of any realm), and its toJSON is a function, or an accessor, whose
 * getter is not called here (`this` would be the prototype): each instance reads it, as JSON.stringify does. When no
 * object of the chain has the property, it is read from the prototype (a Proxy's get trap may give one): that trap
 * gets the prototype as its receiver, once per encoder, and what it throws propagates.
 */
const protoToJSON = (proto: object): boolean => {
  for (let o: object | null = proto; o !== null; o = protoOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, "toJSON")
    if (d !== undefined) {
      if (isObjectProto(o)) { return false }
      return hasOwn.call(d, "value") ? typeof d.value === "function" : true
    }
  }
  return hasToJSON(proto)
}

/** whether the object has a toJSON method that is called (own or inherited, not from an Object.prototype of any realm) */
export const hasToJSON = (v: object): boolean => isToJSON(v, (v as { toJSON?: unknown }).toJSON)

class Shape {
  public next: Map<string, Shape> | null
  /** cached classification (a type index or K_MAP), K_SHAPE until computed */
  public result: number
  public keys: string[]
  /** a key on the way here is "toJSON" (possible only when a type declares such a prop) */
  public readonly json: boolean
  constructor (json: boolean) {
    this.next = null
    this.result = K_SHAPE
    this.keys = []
    this.json = json
  }
}

const invalid = (message: string): never => fail("INVALID_OPTION", `Invalid option types: ${message}`)

/** a declared type before validate(): its key, its name (the key or a class name) and props as given */
interface Def {
  readonly key: string
  readonly name: unknown
  readonly props: readonly unknown[]
}

/** a type's name and props: strings without lone surrogates, no prop declared twice */
function checkProps (name: string, props: readonly unknown[]): asserts props is readonly string[] {
  const n = props.length
  if (!wellFormed(name)) { invalid(`type name "${name}" has a lone surrogate`) }
  for (let i = 0; i < n; i++) {
    const p = props[i]
    if (typeof p !== "string" || !wellFormed(p)) { invalid(`prop of type "${name}" must be a string without lone surrogates`) }
    // duplicates: a scan for the usual few props, a Set for wide types
    if (n <= SCAN_PROPS ? props.indexOf(p, i + 1) >= 0 : i === 0 && new Set(props).size !== n) {
      invalid(`a prop of type "${name}" is declared twice`)
    }
  }
}

/** whether `f` can be called with `new` (Reflect.construct checks its newTarget before calling anything) */
const constructible = (f: Function): boolean => {
  try {
    Reflect.construct(Object, [], f)
    return true
  } catch {
    return false
  }
}

/** an instance of a class type, made without constructor arguments */
const instanceOf = (key: string, C: new () => object): object => {
  try {
    return new C()
  } catch (e) {
    // checked only here: Reflect.construct per class measured +65% on constructing a codec with class types
    if (!constructible(C)) { return invalid(`type "${key}" must be an array of prop names or a class (${C.name || key} is not a constructor)`) }
    return invalid(`class type "${key}" must be constructible with no arguments (new ${C.name || key}() threw: ${e instanceof Error ? e.message : String(e)})`)
  }
}

/**
 * @internal
 * Declared types and the resolution of values to them. Types are never inferred. One rule, shared by every
 * encoding path (reset, patches, snapshots, detached values):
 * 1. a Date or binary value is a leaf;
 * 2. an object whose toJSON is a function is encoded as the result of calling it once, when the method is an
 *    enumerable own property, inherited from a prototype other than Object.prototype, or, on an instance of a
 *    declared class whose constructor creates a toJSON property, an own property (also a non-enumerable one); the
 *    result is not asked for toJSON again (as JSON.stringify does, so `toJSON() { return this }` works) and is
 *    classified by the other rules: it can be a leaf, typed or a map;
 * 3. an instance of a declared class gets its class (by prototype) unless it has keys outside it;
 * 4. other objects get the first declared type whose props contain all their keys; anything else (and an
 *    empty object) is a map.
 * A typed object's props are read as for…in lists them: by property access when its prototype is Object.prototype
 * or null (the common case), or when its keys are all the props; otherwise (K_PARTIAL) only the props it lists, so
 * that a getter or method of its prototype named like a missing prop is not read.
 */
export class TypeRegistry {
  /** the declared types, created by validate() from `defs` */
  public types: TypeInfo[]
  /** the type definitions as given: names and props not checked yet */
  private readonly defs: readonly Def[]
  /** declared classes: prototype → type index */
  private readonly ctors: Map<object, number>
  /**
   * prototype → K_IS_* / K_FOREIGN / K_TOJSON / type index / K_SHAPE, created on first use; weak, so that a long-lived
   * codec does not keep the prototypes it saw alive (with them a whole realm: a vm context, an iframe)
   */
  private protoKinds: WeakMap<object, number> | null
  private lastProto: object | undefined
  private lastKind: number
  private prevProto: object | undefined
  private prevKind: number
  private props: Set<string> | null
  private maxProps: number
  private readonly root: Shape
  private shapes: number
  private lastShape: Shape | null
  private validated: boolean

  constructor (defs: readonly Def[], ctors: Map<object, number>) {
    if (defs.length > MAX_TYPES) { invalid(`${defs.length} types, at most ${MAX_TYPES}`) }
    this.types = []
    this.defs = defs
    this.ctors = ctors
    this.protoKinds = null
    this.lastProto = undefined
    this.lastKind = K_SHAPE
    this.prevProto = undefined
    this.prevKind = K_SHAPE
    this.props = null
    this.maxProps = 0
    this.root = new Shape(false)
    this.shapes = 0
    this.lastShape = null
    this.validated = false
  }

  /**
   * from user type definitions: arrays of props or classes (named by the class name, props of a new instance); the
   * own enumerable keys of `defs`, as for options (inherited ones are not types)
   */
  public static from (defs: unknown): TypeRegistry {
    const types: Def[] = []
    const ctors = new Map<object, number>()
    if (defs !== undefined) {
      if (typeof defs !== "object" || defs === null || Array.isArray(defs)) { return invalid("an object of type definitions expected") }
      for (const key of Object.keys(defs)) {
        const def: unknown = (defs as TypeDefs)[key]
        let name: unknown = key
        let props: readonly unknown[]
        if (Array.isArray(def)) {
          // each prop read once, into a plain array (validate() checks the copy)
          props = copyArray(def)
        } else if (typeof def === "function") {
          // called without arguments, as 0.4 did: a class whose constructor needs them gets undefined
          const C = def as new () => object
          ctors.set(C.prototype as object, types.length)
          name = (C as { name?: unknown }).name
          props = Object.getOwnPropertyNames(instanceOf(key, C))
        } else {
          return invalid(`type "${key}" must be an array of prop names or a class`)
        }
        types.push({ key, name, props })
      }
    }
    return new TypeRegistry(types, ctors)
  }

  /**
   * checks names and props once per registry (by the codecs, so that constructing a `PatchPack` stays cheap) and
   * creates the types: strings without lone surrogates, no prop declared twice
   */
  public validate (): void {
    if (this.validated) { return }
    const budget = newBudget()
    const types: TypeInfo[] = []
    let max = 0
    for (const { key, name, props } of this.defs) {
      // a class's name (a static `name` may be anything): it is sent with the types
      if (typeof name !== "string") { return invalid(`class type "${key}" must have a string name (its name is ${typeof name})`) }
      checkProps(name, props)
      types.push(new TypeInfo(types.length, name, props, budget))
      if (props.length > max) { max = props.length }
    }
    this.types = types
    this.maxProps = max
    this.validated = true
  }

  /** classifies an object (not an array): type index, K_PARTIAL - type index, or K_MAP / K_DATE / K_BINARY / K_TOJSON */
  public classify (v: object): number {
    const proto = protoOf(v)
    if (proto === OBJECT_PROTO || proto === null) { return this.byShape(v) }
    let k = proto === this.lastProto ? this.lastKind : this.protoKind(proto)
    if (k < K_SHAPE) { k = this.builtin(v, proto, k) }
    if (k >= 0) {
      // an own toJSON method (the class declares the prop): rule 2 before rule 3
      const t = this.types[k]
      if (t.json && hasToJSON(v)) { return K_TOJSON }
      const listed = this.fits(t, v)
      if (listed < 0) { return this.shapeOf(v) }
      return listed === t.props.length ? k : K_PARTIAL - k
    }
    return k === K_SHAPE ? this.shapeOf(v) : k
  }

  /**
   * classifies the result of a toJSON call, which is not asked for toJSON again (rule 2): what classify finds K_TOJSON
   * (the result has a toJSON method too, or it is the object itself, whose toJSON turned out not to be a function: a
   * getter that gave something else, a method removed from the prototype since) gets its declared class or the type
   * of its keys, by rules 3 and 4
   */
  public classifyResult (v: object): number {
    const r = this.classify(v)
    return r === K_TOJSON ? this.withoutJSON(v) : r
  }

  /** rules 3 and 4 for an object that classify found K_TOJSON (rare: not on the paths that classify every object) */
  private withoutJSON (v: object): number {
    const proto = protoOf(v)
    const plain = proto === OBJECT_PROTO || proto === null
    const k = plain ? undefined : this.ctors.get(proto as object)
    if (k !== undefined) {
      const listed = this.fits(this.types[k], v)
      if (listed >= 0) { return listed === this.types[k].props.length ? k : K_PARTIAL - k }
    }
    const keys = forInKeys(v)
    const r = this.match(keys)
    return !plain && r >= 0 && keys.length < this.types[r].props.length ? K_PARTIAL - r : r
  }

  /** what an object is without its keys: K_DATE, K_BINARY, K_TOJSON, or K_MAP (a container: map or typed) */
  public kindOf (v: object): number {
    const proto = protoOf(v)
    if (proto === OBJECT_PROTO || proto === null) { return K_MAP }
    let k = proto === this.lastProto ? this.lastKind : this.protoKind(proto)
    if (k < K_SHAPE) { k = this.builtin(v, proto, k) }
    if (k >= 0) { return this.types[k].json && hasToJSON(v) ? K_TOJSON : K_MAP }
    return k === K_DATE || k === K_BINARY || k === K_TOJSON ? k : K_MAP
  }

  /**
   * what a prototype says about its instances, cached per prototype; the last two are also kept in fields (instances of
   * a few classes interleaved: the WeakMap lookup measured +2% on encoding a tree of 5 classes), so that at most two
   * prototypes stay alive with the codec
   */
  private protoKind (proto: object): number {
    let k: number | undefined
    if (proto === this.prevProto) {
      k = this.prevKind
    } else {
      const kinds = this.protoKinds ?? (this.protoKinds = new WeakMap())
      k = kinds.get(proto)
      if (k === undefined) {
        k = builtinKind(proto)
        if (k === K_SHAPE) { k = this.plainKind(proto) }
        kinds.set(proto, k)
      }
    }
    this.prevProto = this.lastProto
    this.prevKind = this.lastKind
    this.lastProto = proto
    this.lastKind = k
    return k
  }

  /** an object that is not a Date or binary: K_TOJSON, a declared class, or K_SHAPE */
  private plainKind (proto: object): number {
    return protoToJSON(proto) ? K_TOJSON : this.ctors.get(proto) ?? K_SHAPE
  }

  /** the brand check that a K_IS_* or K_FOREIGN prototype asks for */
  private builtin (v: object, proto: object, k: number): number {
    switch (k) {
      case K_IS_DATE: if (isDate(v)) { return K_DATE } break
      case K_IS_VIEW: if (ArrayBuffer.isView(v)) { return K_BINARY } break
      case K_IS_BUFFER: if (isArrayBuffer(v)) { return K_BINARY } break
      case K_IS_SHARED: if (isSharedBuffer(v)) { return K_BINARY } break
      default: {
        const b = brandKind(v)
        return b === K_MAP ? this.plainKind(proto) : b
      }
    }
    return fail("UNSUPPORTED", "Cannot encode value: an object that inherits from Date or a binary type is not one")
  }

  /**
   * a class instance fits its type when all its keys are props (usually in declaration order): the number of its keys,
   * or -1 when it does not fit
   */
  private fits (t: TypeInfo, v: object): number {
    const props = t.props
    let i = 0
    for (const k in v) {
      if (k !== props[i]) { return this.subset(t, v) }
      i++
    }
    return i
  }

  private subset (t: TypeInfo, v: object): number {
    let n = 0
    for (const k in v) {
      if (!t.propIndex.has(k)) { return -1 }
      n++
    }
    return n
  }

  /**
   * byShape for an object whose prototype is not Object.prototype or null: partial when its keys miss a prop, which
   * its prototype chain may have (a getter, a method) and property access would read
   */
  private shapeOf (v: object): number {
    const r = this.byShape(v)
    return r >= 0 && countKeys(v) < this.types[r].props.length ? K_PARTIAL - r : r
  }

  private byShape (v: object): number {
    if (this.maxProps === 0) { return K_MAP }
    const last = this.lastShape
    if (last !== null) {
      const keys = last.keys
      let i = 0
      let same = true
      for (const k in v) {
        if (k !== keys[i]) { same = false; break }
        i++
      }
      if (same && i === keys.length) { return this.shapeResult(last, v) }
    }
    let node = this.root
    let depth = 0
    for (const k in v) {
      let next = node.next === null ? undefined : node.next.get(k)
      if (next === undefined) {
        // a map: an enumerable own toJSON is called by the map paths (as for objects of a codec without types); a
        // non-enumerable own or an Object.prototype toJSON is not, in every path
        if (!this.allProps().has(k) || depth >= this.maxProps) { return K_MAP }
        if (this.shapes >= MAX_SHAPES) { return this.unshaped(v) }
        next = new Shape(node.json || k === "toJSON")
        if (node.next === null) { node.next = new Map() }
        node.next.set(k, next)
        this.shapes++
      }
      node = next
      depth++
    }
    if (node.result === K_SHAPE) {
      const keys = forInKeys(v)
      node.result = this.match(keys)
      node.keys = keys
    }
    this.lastShape = node
    return this.shapeResult(node, v)
  }

  /** byShape without the trie (it is full): the same result, from the keys */
  private unshaped (v: object): number {
    const keys = forInKeys(v)
    const all = this.allProps()
    for (let i = 0; i < keys.length; i++) {
      if (!all.has(keys[i])) { return K_MAP }
    }
    return keys.indexOf("toJSON") >= 0 && hasToJSON(v) ? K_TOJSON : this.match(keys)
  }

  private shapeResult (node: Shape, v: object): number {
    return node.json && hasToJSON(v) ? K_TOJSON : node.result
  }

  private allProps (): Set<string> {
    if (this.props === null) {
      this.props = new Set()
      for (const t of this.types) {
        for (const p of t.props) { this.props.add(p) }
      }
    }
    return this.props
  }

  /** the first declared type whose props contain all keys; an empty object is a map */
  private match (keys: readonly string[]): number {
    if (keys.length === 0) { return K_MAP }
    for (const t of this.types) {
      let all = true
      for (const k of keys) {
        if (!t.propIndex.has(k)) { all = false; break }
      }
      if (all) { return t.index }
    }
    return K_MAP
  }
}
