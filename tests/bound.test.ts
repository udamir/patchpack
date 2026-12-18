import { describe, expect, test } from "vite-plus/test"
import { PatchDecoder, PatchEncoder, applyDecodedPatches } from "../src/index"
import type { JsonPatch } from "../src/index"

describe("bound replica decoding", () => {
  test("matches ordinary replay across typed writes, shifts, shape edits and reused IDs", () => {
    const encoder = new PatchEncoder({ types: { Car: ["x", "y/z", "items"] } })
    const ordinary = new PatchDecoder()
    const bound = new PatchDecoder()
    const frame = encoder.reset({ rows: [{ x: 1, "y/z": 2, items: [1] }], map: {} })
    const expected = ordinary.decodeState(frame)
    const actual = bound.bindState(frame)
    expect(actual).toEqual(expected)
    const held = (actual as { rows: object[] }).rows[0]

    const write = (patches: JsonPatch[]) => {
      const bytes = encoder.encode(patches)
      applyDecodedPatches(expected, ordinary.decode(bytes))
      bound.applyBound(bytes)
      expect(actual).toEqual(expected)
    }
    write([
      { op: "replace", path: "/rows/0/x", value: 3.125 },
      { op: "replace", path: "/rows/0/y~1z", value: true },
      { op: "add", path: "/rows/0", value: { x: 9, "y/z": 4, items: [3] } },
      { op: "replace", path: "/rows/1/x", value: 11 },
      { op: "add", path: "/rows/1/items/0", value: { detail: true } },
      { op: "remove", path: "/rows/0" },
    ])
    expect((actual as { rows: object[] }).rows[0]).toBe(held)
    for (let i = 0; i < 80; i++) {
      write([
        { op: "add", path: "/map/k" + i, value: { rows: [{ x: i }] } },
        { op: "replace", path: "/map/k" + i + "/rows/0/x", value: 100 },
        { op: "remove", path: "/map/k" + i },
      ])
    }
    write([
      { op: "replace", path: "/rows/0/x", value: undefined, oldValue: 11 },
      { op: "add", path: "/rows/0/x", value: null },
      { op: "add", path: "/map/__proto__", value: { nested: true } },
      { op: "add", path: "/map/constructor", value: "field" },
    ])
    expect(Object.getPrototypeOf((actual as { map: object }).map)).toBe(Object.prototype)
    const late = new PatchDecoder()
    expect(late.bindState(encoder.snapshot(expected))).toEqual(expected)
    const next = encoder.encode({ op: "replace", path: "/rows/0/x", value: "done" })
    late.applyBound(next)
    bound.applyBound(next)
    expect((actual as { rows: [{ x: string }] }).rows[0].x).toBe("done")
  })

  test("isolates sessions and recovers from malformed and stale frames", () => {
    const writer = new PatchEncoder({ sessionCheck: true, types: { Root: ["x", "y"] } })
    const decoder = new PatchDecoder()
    expect(() => decoder.applyBound(Uint8Array.of())).toThrow(/bindState/)
    const boot = writer.reset({ x: 1, y: 2 })
    const replica = decoder.bindState<{ x: number; y: number }>(boot)
    expect(() => decoder.decodeState(boot)).toThrow(/bindState/)
    expect(() => decoder.decode(Uint8Array.of())).toThrow(/applyBound/)
    expect(() => decoder.bindState(Uint8Array.of())).toThrow()
    decoder.applyBound(writer.encode({ op: "replace", path: "/x", value: 3 }))
    expect(replica.x).toBe(3)
    const packet = writer.encode([{ op: "replace", path: "/x", value: 4 }, { op: "replace", path: "/y", value: 9876543 }])
    expect(() => decoder.applyBound(packet.subarray(0, packet.length - 1))).toThrow()
    expect(() => decoder.applyBound(packet)).toThrow(/half-updated/)
    const rebound = decoder.bindState(writer.reset({ x: 18, y: 10 }))
    expect(() => decoder.applyBound(packet)).toThrow(/another session/)
    decoder.applyBound(writer.encode({ op: "replace", path: "/y", value: 11 }))
    expect(rebound).toEqual({ x: 18, y: 11 })
  })

  test("holds no receive buffer and does not share state across subscribers", () => {
    const writer = new PatchEncoder()
    const a = new PatchDecoder()
    const b = new PatchDecoder()
    const boot = writer.reset({ bag: {} })
    const aState = a.bindState<{ bag: { bytes?: Uint8Array } }>(boot)
    const bState = b.bindState(boot)
    const packet = writer.encode({ op: "add", path: "/bag/bytes", value: Uint8Array.of(17, 47) })
    a.applyBound(packet)
    b.applyBound(packet)
    packet.fill(0)
    expect(aState).toEqual({ bag: { bytes: Uint8Array.of(17, 47) } })
    expect(bState).toEqual(aState)
    expect((bState as typeof aState).bag.bytes).not.toBe(aState.bag.bytes)
  })
})

test("bound notifications follow wire order after replay and recover from listener errors", () => {
  const encoder = new PatchEncoder({ types: { Position: ["x", "y"] } })
  const decoder = new PatchDecoder()
  const replica = decoder.bindState<{ rows: { x: number; y: number }[]; map: Record<string, number> }>(
    encoder.reset({ rows: [{ x: 0, y: 0 }], map: {} }),
  )
  const position = replica.rows[0]
  const changes: [object, string | number][] = []
  const frame = encoder.encode([
    { op: "replace", path: "/rows/0/x", value: 1 },
    { op: "add", path: "/map/a", value: 4 },
    { op: "add", path: "/rows/0", value: { x: 0, y: 0 } },
    { op: "replace", path: "/rows/1/x", value: 2, oldValue: 1 },
    { op: "remove", path: "/map/a" },
  ])
  expect(() => decoder.applyBound(frame, (target, key) => {
    changes.push([target, key])
    expect(position.x).toBe(2)
    if (changes.length === 1) { throw new Error("listener failed") }
  })).toThrow("listener failed")
  expect(changes.map(([, key]) => key)).toEqual(["x", "a", 0, "x", "a"])
  expect(changes[0]?.[0]).toBe(position)
  expect(changes[3]?.[0]).toBe(position)
  expect(changes[1]?.[0]).toBe(replica.map)
  expect(changes[2]?.[0]).toBe(replica.rows)
  const next = encoder.encode({ op: "replace", path: "/rows/1/y", value: 3 })
  decoder.applyBound(next)
  expect(position.y).toBe(3)

  const partial = encoder.encode([
    { op: "replace", path: "/rows/1/x", value: 5 },
    { op: "replace", path: "/rows/1/y", value: "truncated" },
  ])
  let notified = false
  expect(() => decoder.applyBound(partial.subarray(0, -1), () => { notified = true })).toThrow()
  expect(notified).toBe(false)
  expect(() => decoder.applyBound(partial)).toThrow(/half-updated/)
})

test("bound replay covers compact and extended scalars, arrays, and reversible removes", () => {
  const encoder = new PatchEncoder({ types: { Position: ["value"] }, strings: ["declared"] })
  const decoder = new PatchDecoder()
  const replica = decoder.bindState<{ item: { value: unknown }; rows: unknown[] }>(
    encoder.reset({ item: { value: 1 }, rows: [1, 2] }),
  )
  const values = [-1, -100, 1000, 3.125, Math.PI, "a".repeat(40), "declared", false, true, null,
    new Date(123), Uint8Array.of(42), { nested: true }, [0]]
  for (const value of values) {
    const bytes = encoder.encode({ op: "replace", path: "/item/value", value })
    decoder.applyBound(bytes, (target, key) => {
      expect(target).toBe(replica.item)
      expect(key).toBe("value")
    })
    expect(replica.item.value).toEqual(value)
  }
  const bytes = encoder.encode([
    { op: "replace", path: "/rows/0", value: "after" },
    { op: "remove", path: "/rows/1", oldValue: 2 },
  ])
  decoder.applyBound(bytes)
  expect(replica.rows).toEqual(["after"])
})

test("reentrant binding and partial snapshots cannot replace a live binding", () => {
  const encoder = new PatchEncoder()
  const decoder = new PatchDecoder()
  const boot = encoder.reset({ x: 1 })
  const state = decoder.bindState<{ x: number }>(boot)
  expect(() => decoder.decodeOne(Uint8Array.of())).toThrow(/applyBound/)
  const frame = encoder.encode({ op: "replace", path: "/x", value: 2 })
  decoder.applyBound(frame, () => {
    expect(() => decoder.bindState(boot)).toThrow(/running/)
  })
  expect(state.x).toBe(2)
  const brokenBody = encoder.reset(0).slice()
  brokenBody[brokenBody.length - 1] = 0xcf
  expect(() => decoder.bindState(brokenBody)).toThrow()
  expect(() => decoder.applyBound(frame)).toThrow(/bindState/)
})
