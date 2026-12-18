import { describe, test, expect } from "vite-plus/test"

import { TypeRegistry, K_MAP, K_DATE, K_BINARY, K_TOJSON, K_PARTIAL } from "../src/schema/types"
import { NodeTable, FREE, TYPED_NODE, MAP_NODE, ARRAY_NODE } from "../src/schema/nodes"
import { KeyTable, ServerKeyTable } from "../src/schema/keys"
import { IdHeap } from "../src/schema/heap"
import { escapeKey, unescapeKey } from "../src/schema/pointer"

class Point {
  public x = 0
  public y = 0
}

class Empty {}

/** a registry with its types created (validate() creates them from the definitions) */
const registry = (defs: unknown): TypeRegistry => {
  const r = TypeRegistry.from(defs)
  r.validate()
  return r
}

const createRegistry = () => registry({ User: ["name", "info"], Item: ["id", "name", "tags"], Point })

describe("types", () => {
  test("types from arrays and classes; a class is named by its class name", () => {
    const unchecked = TypeRegistry.from({ User: ["name"], P: Point })
    // the types are created when they are checked
    expect(unchecked.types).toStrictEqual([])
    const reg = registry({ User: ["name"], P: Point })
    expect(reg.types.map((t) => [t.name, ...t.props])).toStrictEqual([["User", "name"], ["Point", "x", "y"]])
    expect(reg.types[1].index).toBe(1)
  })

  test("too many types", () => {
    const types = Object.fromEntries(Array.from({ length: 65537 }, (_, i) => ["T" + i, ["a"]]))
    expect(() => TypeRegistry.from(types)).toThrow("65537 types, at most 65536")
  })
})

describe("type resolution", () => {
  const reg = createRegistry()
  /** the type's name; "(listed)" when only the props that for…in lists are read (a prototype other than Object.prototype or null, keys missing) */
  const name = (value: any) => {
    const r = reg.classify(value)
    return r >= 0 ? reg.types[r].name : r <= K_PARTIAL ? reg.types[K_PARTIAL - r].name + " (listed)" : r
  }

  test("first type with all keys of the value", () => {
    expect(name({ name: "a" })).toBe("User")
    expect(name({ name: "a", info: "b" })).toBe("User")
    expect(name({ info: "b", name: "a" })).toBe("User")
    expect(name({ id: 1, name: "a" })).toBe("Item")
    expect(name({ x: 1 })).toBe("Point")
    expect(name({ name: 1, foo: 2 })).toBe(K_MAP)
    // repeated shape (one-entry cache) and a known shape again after another one
    expect(name({ id: 2, name: "b" })).toBe("Item")
    expect(name({ id: 3, name: "c" })).toBe("Item")
    expect(name({ x: 1 })).toBe("Point")
  })

  test("empty object is a map", () => {
    expect(name({})).toBe(K_MAP)
  })

  test("class instance gets its class type, also with deleted props", () => {
    expect(name(new Point())).toBe("Point")
    expect(name(new Point())).toBe("Point")
    const p = new Point()
    delete (p as any).x
    expect(name(p)).toBe("Point (listed)")
    const q: any = new Point()
    delete q.x
    q.x = 1 // other key order: all props are keys
    expect(name(q)).toBe("Point")
  })

  test("class instance with props out of its type is matched by keys", () => {
    const p: any = new Point()
    p.name = "a"
    expect(name(p)).toBe(K_MAP)
    const reg2 = registry({ Point, Named: ["x", "y", "name"] })
    expect(reg2.types[reg2.classify(p)].name).toBe("Named")
  })

  test("class instance without own props gets its class type", () => {
    const reg2 = registry({ A: ["a"], Empty })
    expect(reg2.types[reg2.classify(new Empty())].name).toBe("Empty")
  })

  test("objects without prototype or constructor, and unregistered classes", () => {
    const nullProto = Object.create(null)
    nullProto.name = "a"
    expect(name(nullProto)).toBe("User")
    const noConstructor = Object.create(Object.create(null))
    noConstructor.x = 1
    expect(name(noConstructor)).toBe("Point (listed)")
    noConstructor.y = 1
    expect(name(noConstructor)).toBe("Point")
    class Other { public id = 1 }
    expect(name(new Other())).toBe("Item (listed)")
    expect(name(new Other())).toBe("Item (listed)")
  })

  test("Date, binary and toJSON", () => {
    expect(name(new Date())).toBe(K_DATE)
    expect(name(new Uint8Array(1))).toBe(K_BINARY)
    expect(name(new ArrayBuffer(1))).toBe(K_BINARY)
    class J { toJSON () { return 1 } }
    expect(name(new J())).toBe(K_TOJSON)
    // a plain object's own toJSON (not a declared prop) leaves it a map: the map paths call an enumerable one
    expect(name({ toJSON: () => 1 })).toBe(K_MAP)
    expect(name({ name: 1, toJSON: 1 })).toBe(K_MAP)
  })

  test("without types everything is a map", () => {
    const empty = registry(undefined)
    expect(empty.classify({ a: 1 })).toBe(K_MAP)
  })

  test("more keys than the largest type cannot be typed", () => {
    const r = registry({ A: ["a"], B: ["b"] })
    expect(r.classify({ a: 1, b: 1 })).toBe(K_MAP)
    expect(r.classify({ b: 1 })).toBe(1)
  })

  test("the shape cache is bounded", () => {
    const props = Array.from({ length: 100 }, (_, i) => "p" + i)
    const r = registry({ T: [...props, "toJSON"] })
    for (let i = 0; i < 100; i++) {
      for (let j = 0; j < 100; j++) {
        if (i !== j) { expect(r.classify({ [props[i]]: 1, [props[j]]: 2 })).toBe(0) }
      }
    }
    expect((r as any).shapes).toBe(4096)
    // past the bound, objects are matched without caching, with the same results as through the cache
    expect(r.classify({ p1: 1, p0: 2 })).toBe(0)
    expect(r.classify({ p99: 1, p98: 2, p97: 3 })).toBe(0)
    expect(r.classify({ p99: 1, p98: 2, x: 1 })).toBe(K_MAP)
    expect(r.classify({ p99: 1, p98: 2, x: 1, toJSON: () => 1 })).toBe(K_MAP)
    // a declared prop named toJSON: a function there means toJSON, as through the cache
    expect(r.classify({ p99: 1, p98: 2, toJSON: () => 1 })).toBe(K_TOJSON)
    expect(r.classifyResult({ p99: 1, toJSON: 1 })).toBe(0)
  })

  test("a declared prop named toJSON: a function there still means toJSON", () => {
    const r = registry({ T: ["toJSON", "a"] })
    expect(r.classifyResult({ toJSON: 5, a: 1 })).toBe(0)
    expect(r.classify({ toJSON: () => 5, a: 1 })).toBe(K_TOJSON)
    expect(r.classify({ toJSON: () => 5, a: 1 })).toBe(K_TOJSON)
    expect(r.classifyResult({ toJSON: 6, a: 2 })).toBe(0)
  })
})

describe("node table", () => {
  test("lowest-free ids, subtree free, growth", () => {
    const t = new NodeTable(new ServerKeyTable(), true)
    t.init(t.nextFree(), MAP_NODE, 0, 0, -1, 0)
    expect(t.root).toBe(0)
    for (let i = 0; i < 100; i++) {
      const id = t.nextFree()
      t.init(id, TYPED_NODE, 0, 2, 0, t.mapAppend(0, "k" + i, -1))
      const child = t.nextFree()
      t.init(child, ARRAY_NODE, 0, 3, id, 1)
    }
    expect(t.live).toBe(201)
    expect(t.kind.length).toBeGreaterThanOrEqual(201)
    // free k10 (ids 21, 22) and k3 (ids 7, 8): the next ids are the lowest free ones
    t.clearKid(0, 10)
    t.mapRemove(0, 10)
    t.clearKid(0, 3)
    t.mapRemove(0, 3)
    expect(t.live).toBe(197)
    expect([t.nextFree(), t.nextFree(), t.nextFree(), t.nextFree(), t.nextFree()]).toStrictEqual([7, 8, 21, 22, 201])
    expect(t.kid(0, 3)).toBe(-1)
    t.clearKid(0, 3)
  })

  test("many alloc/free cycles keep nextId bounded", () => {
    const t = new NodeTable(new ServerKeyTable(), true)
    t.init(t.nextFree(), ARRAY_NODE, 0, 0, -1, 0)
    for (let i = 0; i < 1_000_000; i++) {
      t.arrayInsert(0, 0)
      t.init(t.nextFree(), MAP_NODE, 0, 0, 0, 0)
      t.clearKid(0, 0)
      t.arrayRemove(0, 0)
    }
    expect(t.nextId).toBe(2)
    expect(t.live).toBe(1)
  })

  test("array insert and remove reindex container children", () => {
    const t = new NodeTable(new KeyTable(), false)
    t.init(t.nextFree(), ARRAY_NODE, 0, 3, -1, 0)
    t.arrayInsert(0, 3) // no kids yet
    t.arrayRemove(0, 3)
    const a = t.nextFree()
    t.init(a, MAP_NODE, 0, 0, 0, 1)
    const b = t.nextFree()
    t.init(b, MAP_NODE, 0, 0, 0, 2)
    t.arrayInsert(0, 0)
    expect([t.pos[a], t.pos[b]]).toStrictEqual([2, 3])
    t.arrayInsert(0, 4)
    t.arrayRemove(0, 4)
    t.arrayRemove(0, 0)
    expect([t.pos[a], t.pos[b]]).toStrictEqual([1, 2])
    expect(t.kids[0]).toStrictEqual([-1, a, b])
  })

  test("map slots: linear scan, slotOf past 8 slots, holes and compaction", () => {
    const t = new NodeTable(new ServerKeyTable(), true)
    t.init(t.nextFree(), MAP_NODE, 0, 0, -1, 0)
    for (let i = 0; i < 8; i++) { t.mapAppend(0, "k" + i, -1) }
    expect(t.maps[0]!.slotOf).toBeNull()
    expect(t.slotOf(0, "k7")).toBe(7)
    expect(t.slotOf(0, "x")).toBe(-1)
    for (let i = 8; i < 40; i++) { t.mapAppend(0, "k" + i, -1) }
    expect(t.maps[0]!.slotOf).not.toBeNull()
    expect(t.slotOf(0, "k39")).toBe(39)
    expect(t.slotOf(0, "x")).toBe(-1)
    const child = t.nextFree()
    t.init(child, ARRAY_NODE, 0, 0, 0, 39)
    for (let i = 0; i < 20; i++) { t.mapRemove(0, i) }
    // 20 holes of 40 slots: not yet more than half
    expect(t.maps[0]!.holes).toBe(20)
    expect(t.hasSlot(0, 0)).toBe(false)
    expect(t.hasSlot(0, 20)).toBe(true)
    expect(t.hasSlot(0, 40)).toBe(false)
    t.mapRemove(0, 20)
    expect(t.maps[0]!.holes).toBe(0)
    expect(t.maps[0]!.keys).toStrictEqual(Array.from({ length: 19 }, (_, i) => "k" + (21 + i)))
    expect(t.pos[child]).toBe(18)
    expect(t.slotOf(0, "k39")).toBe(18)
    for (let i = 0; i < 16; i++) { t.mapRemove(0, i) }
    expect(t.maps[0]!.keys).toStrictEqual(["k37", "k38", "k39"])
    expect(t.maps[0]!.slotOf).toBeNull()
    expect(t.slotOf(0, "k38")).toBe(1)
  })

  test("client maps never build slotOf; holes from snapshots", () => {
    const t = new NodeTable(new KeyTable(), false)
    t.init(t.nextFree(), MAP_NODE, 0, 0, -1, 0)
    for (let i = 0; i < 20; i++) { t.mapAppend(0, "k" + i, -1) }
    t.mapHole(0)
    t.setKid(0, 2, 5)
    t.mapHole(0)
    expect(t.maps[0]!.slotOf).toBeNull()
    expect(t.maps[0]!.holes).toBe(2)
    expect(t.kids[0]!.length).toBe(22)
  })

  test("rebuildFree and reserve after a snapshot with explicit ids", () => {
    const t = new NodeTable(new KeyTable(), false)
    t.reserve(200)
    t.init(150, MAP_NODE, 0, 0, -1, 0)
    t.init(3, ARRAY_NODE, 0, 0, 150, 0)
    t.nextId = 151
    t.rebuildFree()
    expect(t.heap.n).toBe(149)
    expect(t.nextFree()).toBe(0)
    expect(t.kind[3]).toBe(ARRAY_NODE)
    expect(t.kind[4]).toBe(FREE)
  })
})

describe("key table", () => {
  test("refcounts, lowest-free reuse and limits", () => {
    const k = new ServerKeyTable(3)
    expect(k.add("a")).toBe(0)
    expect(k.add("b")).toBe(1)
    k.refs[0]++
    expect(k.accepts("c")).toBe(true)
    expect(k.accepts("x".repeat(65))).toBe(false)
    k.release(0)
    expect(k.live(0)).toBe(true)
    k.release(0)
    expect(k.live(0)).toBe(false)
    expect(k.idOf.has("a")).toBe(false)
    expect(k.add("c")).toBe(0)
    expect(k.add("d")).toBe(2)
    expect(k.accepts("e")).toBe(false)
    expect(k.count).toBe(3)
    for (let i = 3; i < 40; i++) { k.set(i, "k" + i) }
    expect(k.refs.length).toBeGreaterThanOrEqual(40)
    k.clear()
    expect(k.count).toBe(0)
    expect(k.live(0)).toBe(false)
  })

  test("snapshot entries must be referenced", () => {
    const k = new KeyTable()
    k.set(2, "a")
    k.nextId = 3
    expect(k.live(2)).toBe(true)
    expect(k.rebuildFree()).toBe(false)
    k.refs[2] = 1
    expect(k.rebuildFree()).toBe(true)
    expect(k.heap.n).toBe(2)
  })
})

describe("id heap", () => {
  test("pops in ascending order whatever the push order", () => {
    const h = new IdHeap()
    const ids = Array.from({ length: 100 }, (_, i) => (i * 37) % 100)
    for (const id of ids) { h.push(id) }
    const out: number[] = []
    while (h.n) { out.push(h.pop()) }
    expect(out).toStrictEqual(Array.from({ length: 100 }, (_, i) => i))
  })
})

describe("JSON pointer escaping", () => {
  test("escape and unescape", () => {
    expect(escapeKey("a")).toBe("a")
    expect(escapeKey("a/b~c")).toBe("a~1b~0c")
    expect(escapeKey("~1")).toBe("~01")
    expect(unescapeKey("a~1b~0c")).toBe("a/b~c")
    expect(unescapeKey("~01")).toBe("~1")
    expect(unescapeKey("a~2")).toBeUndefined()
    expect(unescapeKey("a~")).toBeUndefined()
  })
})
