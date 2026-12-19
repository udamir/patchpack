import { expect, test } from "vite-plus/test"
import { PatchDecoder, PatchEncoder, PatchpackError } from "../src/index"
import type { JsonPatch, PatchLocation, PatchBatch } from "../src/index"

const types = { Root: ["roster", "array", "meta"], Actor: ["x", "y", "optional", "a/b", "__proto__"] }
const actor = () => ({ x: 1, y: 2, "a/b": 3 })
const world = () => ({ roster: { "a/~": actor() }, array: [actor(), actor()], meta: 1 })

test.each([true, false])("locations produce ordinary ordered frames with codegen %s", (codegen) => {
  const root = world()
  const e = new PatchEncoder({ types, codegen })
  const ref = new PatchEncoder({ types, codegen })
  const dec = new PatchDecoder()
  const seen = new Map<object, PatchLocation>()
  const keys: unknown[] = []
  const snapshot = e.bindState(root, (value, loc, parent, key) => {
    seen.set(value, loc)
    keys.push(key)
    if (parent) expect(parent.index).toBeLessThan(loc.index)
  })
  expect(snapshot).toEqual(ref.reset(root))
  const state = dec.bindState<typeof root>(snapshot)
  expect(keys).toEqual([undefined, "roster", "a/~", "array", 0, 1])
  const a = seen.get(root.roster["a/~"])!
  const roster = seen.get(root.roster)!
  const array = seen.get(root.array)!
  const first = seen.get(root.array[0])!
  expect(first.fields).toBe(a.fields)
  expect(Object.isFrozen(a.fields)).toBe(true)
  expect(Object.isFrozen(a)).toBe(true)
  expect(a.fields!["__proto__"]).toBe(4)
  const q = e.beginBatch()
  const next = actor()
  q.replaceAt(a, a.fields!["x"]!, 255)
  q.addAt(a, "optional", true)
  q.removeAt(a, "optional", true)
  q.replaceAt(a, "a/b", -234)
  q.replaceAt(a, 1, 0.15, 2)
  q.replaceAt(a, 1, null)
  q.replaceAt(a, 1, false)
  q.replaceAt(a, 1, "test")
  q.addAt(roster, "new/~", next)
  q.addAt(array, 0, actor())
  q.replaceAt(first, 0, 123456)
  q.replaceAt(array, 0, 2)
  q.addAt(array, "-", actor())
  q.patch({ op: "replace", path: "/meta", value: 3 })
  const expected: JsonPatch[] = [
    { op: "replace", path: "/roster/a~1~0/x", value: 255 },
    { op: "add", path: "/roster/a~1~0/optional", value: true },
    { op: "remove", path: "/roster/a~1~0/optional", oldValue: true },
    { op: "replace", path: "/roster/a~1~0/a~1b", value: -234 },
    { op: "replace", path: "/roster/a~1~0/y", value: 0.15, oldValue: 2 },
    { op: "replace", path: "/roster/a~1~0/y", value: null },
    { op: "replace", path: "/roster/a~1~0/y", value: false },
    { op: "replace", path: "/roster/a~1~0/y", value: "test" },
    { op: "add", path: "/roster/new~1~0", value: next },
    { op: "add", path: "/array/0", value: actor() },
    { op: "replace", path: "/array/1/x", value: 123456 },
    { op: "replace", path: "/array/0", value: 2 },
    { op: "add", path: "/array/-", value: actor() },
    { op: "replace", path: "/meta", value: 3 },
  ]
  expect(q.length).toBe(expected.length)
  const bytes = q.finish()
  expect(q.length).toBe(0)
  expect(bytes).toEqual(ref.encode(expected))
  const log: unknown[] = []
  dec.applyBound(bytes, (_, key) => log.push(key))
  expect(log).toEqual(["x", "optional", "optional", "a/b", "y", "y", "y", "y", "new/~", 0, "x", 0, 3, "meta"])
  expect(state.array[1].x).toBe(123456)
  q.replaceAt(seen.get(next)!, 0, 37)
  q.removeAt(roster, "a/~")
  const retained = bytes.slice()
  dec.applyBound(q.finish())
  expect(bytes).toEqual(retained)
  expect(state.roster).toEqual({ "new/~": { ...actor(), x: 37 } })
  expect(() => q.finish()).not.toThrow()
})

test("foreign, stale, forged and missing locations cannot redirect writes", () => {
  const e = new PatchEncoder({ types })
  const root = world()
  const locs = new Map<object, PatchLocation>()
  const receive = (obj: object, loc: PatchLocation) => {
    locs.set(obj, loc)
  }
  expect(() => e.beginBatch()).toThrow()
  expect(() => e.bindState(root, null as never)).toThrow()
  e.bindState(root, receive)
  const q = e.beginBatch()
  const old = locs.get(root.roster["a/~"])!
  const array = locs.get(root.array)!
  const roster = locs.get(root.roster)!
  const bad = () => expect(() => q.finish()).toThrow(PatchpackError)
  for (const index of [undefined, -1, 1.5, 333, 2, "x"]) {
    q.replaceAt({ index } as PatchLocation, 0, 7)
    bad()
  }
  q.replaceAt(null as never, 0, 1)
  bad()
  for (const key of ["missing", "optional", -1, 9, 0.5, null as never]) {
    q.replaceAt(old, key, 5)
    bad()
  }
  for (const key of ["0", 2, "-"]) {
    q.removeAt(array, key)
    bad()
  }
  q.addAt(roster, 1, 7)
  bad()
  q.replaceAt(roster, "missing", 8)
  bad()
  const other = new PatchEncoder({ types })
  other.bindState(world(), () => {})
  const second = other.beginBatch()
  second.replaceAt(old, 0, 4)
  expect(() => second.finish()).toThrow(/foreign/)
  q.removeAt(roster, "a/~")
  const fresh = actor()
  q.addAt(roster, "a/~", fresh)
  q.finish()
  expect(locs.get(fresh)!.index).toBe(old.index)
  q.replaceAt(old, 0, 4)
  bad()
  q.replaceAt(locs.get(fresh)!, 0, 4)
  q.clear()
  expect(q.length).toBe(0)
  e.reset(root)
  q.replaceAt(locs.get(fresh)!, 0, 4)
  bad()
  e.bindState(root, receive)
  q.removeAt(locs.get(root.roster)!, "a/~")
  q.replaceAt(locs.get(root.roster["a/~"])!, 0, 5)
  bad()
  expect(() => e.beginBatch()).toThrow(/healthy/)
})

test("bindings include generated types, partial classes and ordinary subtree additions", () => {
  class Unit {
    x = 1
    y = 2
  }
  const e = new PatchEncoder({ types: { Unit }, sessionCheck: true })
  const d = new PatchDecoder({ types: { Unit } })
  let list!: PatchLocation
  let last!: PatchLocation
  const root = Array.from({ length: 200 }, () => new Unit())
  const snap = e.bindState(
    root,
    (value, loc) => {
      if (value === root) list = loc
      else last = loc
    },
    { types: false },
  )
  d.decodeState(snap)
  const b = e.beginBatch()
  b.replaceAt(last, 0, 9)
  expect(d.decode(b.finish())[0].path).toBe("/199/x")
  const partial: Partial<Unit> = new Unit()
  delete partial.y
  d.decode(e.encode({ op: "add", path: "/-", value: partial }))
  b.addAt(last, 1, 100)
  b.removeAt(list, 0)
  b.replaceAt(last, 1, 101)
  expect(d.decode(b.finish()).map((p) => p.path)).toEqual(["/200/y", "/0", "/199/y"])
  expect(d.decode(b.finish())).toEqual([])
})

test("reentrancy is blocked, failed callbacks poison partial sessions and reset recovers", () => {
  const e = new PatchEncoder()
  let b!: PatchBatch
  let parent!: PatchLocation
  e.bindState({ a: 1 }, (_, loc, container) => {
    if (!container) {
      parent = loc
      return
    }
    expect(() => b.finish()).toThrow(/batch/)
    expect(() => b.clear()).toThrow(/batch/)
    expect(() => b.removeAt(parent, "a")).toThrow(/batch/)
    expect(() => e.reset({})).toThrow(/running/)
    throw Error("callback failure")
  })
  b = e.beginBatch()
  b.addAt(parent, "b", {})
  expect(() => b.finish()).toThrow("callback failure")
  expect(b.length).toBe(0)
  expect(() => e.encode([])).toThrow(/half-updated/)
  e.reset({ a: 1 })
  expect(() => e.encode({ op: "add", path: "/b", value: {} })).not.toThrow()
})

test("locations identify occurrences and remain stable across join snapshots", () => {
  const shared = actor()
  const e = new PatchEncoder({ types })
  const d = new PatchDecoder()
  const all: PatchLocation[] = []
  const snap = e.bindState([shared, shared], (value, loc) => {
    if (value === shared) all.push(loc)
  })
  d.decodeState(snap)
  e.snapshot([shared, shared])
  expect(all).toHaveLength(2)
  expect(all[0]).not.toBe(all[1])
  const batch = e.beginBatch()
  const numbers = [
    0,
    -0,
    127,
    128,
    255,
    256,
    -33,
    2 ** 30,
    Number.MAX_SAFE_INTEGER,
    Math.fround(0.35),
    Math.PI,
    NaN,
    Infinity,
  ]
  for (const value of numbers) batch.replaceAt(all[1], 0, value)
  batch.replaceAt(all[0], 1, 99)
  const ordinary = new PatchEncoder({ types })
  ordinary.reset([shared, shared])
  const packet = batch.finish()
  expect(packet).toEqual(
    ordinary.encode([
      ...numbers.map((value) => ({ op: "replace" as const, path: "/1/x", value })),
      { op: "replace", path: "/0/y", value: 99 },
    ]),
  )
  expect(d.decode(packet).at(-1)).toEqual({ op: "replace", path: "/0/y", value: 99 })
})

test("location resolves live JSON Pointers after reset and shares prepared identities", () => {
  const enc = new PatchEncoder({ types })
  const dec = new PatchDecoder()
  const root = world()
  const state = dec.bindState<typeof root>(enc.reset(root))
  const path = "/roster/a~1~0"
  const field = enc.prepareField(path + "/x")!
  const loc = enc.location(path)
  expect(enc.location(path)).toBe(loc)
  expect(loc.fields!["x"]).toBe(0)
  expect(enc.location("/roster").fields).toBeUndefined()
  const q = enc.beginBatch()
  q.replaceAt(loc, "x", 5)
  q.replaceAt(enc.location(""), "meta", 4)
  q.addAt(enc.location("/array"), 0, actor())
  const first = enc.location("/array/0")
  dec.applyBound(q.finish())
  expect(enc.location("/array/1")).toBe(first)
  expect(state.meta).toBe(4)
  expect(state.roster["a/~"].x).toBe(5)
  dec.applyBound(enc.encodePrepared([{ field, value: 6 }]))
  expect(state.roster["a/~"].x).toBe(6)

  dec.applyBound(enc.encode({ op: "replace", path, value: actor() }))
  const fresh = enc.location(path)
  expect(fresh).not.toBe(loc)
  q.replaceAt(loc, "x", 7)
  expect(() => q.finish()).toThrowError(expect.objectContaining({ code: "BAD_PATH" }))
  q.replaceAt(fresh, "x", 8)
  dec.applyBound(q.finish())
  expect(state.roster["a/~"].x).toBe(8)
  enc.reset(root)
  expect(enc.location(path)).not.toBe(fresh)
})

test("location shares bindState handles and rejects invalid lookups without changing the session", () => {
  const enc = new PatchEncoder()
  const root = { player: { x: 1 } }
  const bad = expect.objectContaining({ code: "BAD_PATH" })
  expect(() => enc.location("")).toThrowError(expect.objectContaining({ code: "POISONED" }))
  enc.reset(42)
  expect(() => enc.location("")).toThrowError(bad)
  let bound: PatchLocation | undefined
  enc.bindState(root, (value, loc) => {
    if (value === root.player) { bound = loc }
    expect(() => enc.location("")).toThrowError(expect.objectContaining({ code: "REENTRANT" }))
  })
  for (const path of [null as never, "player", "/missing", "/player/x", "/~2"]) {
    expect(() => enc.location(path)).toThrowError(bad)
  }
  expect(enc.location("/player")).toBe(bound)
  const batch = enc.beginBatch()
  batch.addAt(enc.location(""), "inventory", [])
  expect(() => enc.location("/inventory")).toThrowError(bad)
  batch.finish()
  batch.addAt(enc.location("/inventory"), "-", "sword")
  expect(() => batch.finish()).not.toThrow()
})
