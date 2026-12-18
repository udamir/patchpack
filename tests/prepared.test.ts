import { describe, expect, test } from "vite-plus/test"
import { PatchDecoder, PatchEncoder, applyDecodedPatches } from "../src/index"
import type { JsonPatch, PreparedField, PreparedValue } from "../src/index"

const types = { Vehicle: ["x", "mode", ...Array.from({ length: 16 }, (_, i) => "spare" + i), "y/z"] }
const initial = () => ({ cars: [{ x: 1, mode: "idle", "y/z": 2 }, { x: 3, mode: "idle", "y/z": 4 }] })

describe("prepared scalar replacements", () => {
  test("keeps ordinary wire bytes for mixed and escaped typed fields", () => {
    const standard = new PatchEncoder({ types, strings: ["idle", "drive"] })
    const prepared = new PatchEncoder({ types, strings: ["idle", "drive"] })
    const decoder = new PatchDecoder()
    standard.reset(initial())
    const replica = decoder.decodeState(prepared.reset(initial()))
    const x = prepared.prepareField("/cars/0/x")!
    const mode = prepared.prepareField("/cars/0/mode")!
    const y = prepared.prepareField("/cars/0/y~1z")!
    const add: JsonPatch = { op: "add", path: "/cars/-", value: { x: 5, mode: "idle", "y/z": 6 } }
    const wire = prepared.encodePrepared([{ field: x, value: -0 }, { field: mode, value: "drive" }, { field: y, value: 3.125 }, add])
    expect(wire).toEqual(standard.encode([
      { op: "replace", path: "/cars/0/x", value: -0 },
      { op: "replace", path: "/cars/0/mode", value: "drive" },
      { op: "replace", path: "/cars/0/y~1z", value: 3.125 },
      add,
    ]))
    applyDecodedPatches(replica, decoder.decode(wire))
    expect(replica).toEqual({ cars: [{ x: 0, mode: "drive", "y/z": 3.125 }, initial().cars[1], add.value] })
  })

  test("follows a surviving object across index shifts and rejects recycled IDs", () => {
    const encoder = new PatchEncoder({ types })
    const decoder = new PatchDecoder()
    const replica = decoder.decodeState(encoder.reset(initial()))
    const gone = encoder.prepareField("/cars/0/x")!
    const retained = encoder.prepareField("/cars/1/x")!
    applyDecodedPatches(replica, decoder.decode(encoder.encodePrepared([
      { op: "remove", path: "/cars/0" },
      { op: "add", path: "/cars/0", value: { x: 11, mode: "idle", "y/z": 0 } },
      { op: "remove", path: "/cars/0" },
      { field: retained, value: 49 },
    ])))
    expect(replica).toEqual({ cars: [{ ...initial().cars[1], x: 49 }] })
    expect(() => encoder.encodePrepared([{ field: gone, value: 9 }])).toThrow(/stale/)
    encoder.reset(initial())
    expect(() => encoder.encodePrepared([{ field: retained, value: 9 }])).toThrow(/stale/)
  })

  test("resolves one typed object for several raw field names", () => {
    const encoder = new PatchEncoder({ types })
    const normal = new PatchEncoder({ types })
    const other = new PatchEncoder({ types })
    encoder.reset(initial())
    normal.reset(initial())
    other.reset(initial())

    const object = encoder.prepareObject("/cars/0")!
    expect(encoder.prepareObject("/cars")).toBeUndefined()
    expect(encoder.prepareObjectField(object, "missing")).toBeUndefined()
    expect(encoder.prepareObjectField(object, "spare0")).toBeUndefined()
    expect(() => other.prepareObjectField(object, "x")).toThrow(/foreign/)

    const x = encoder.prepareObjectField(object, "x")!
    const y = encoder.prepareObjectField(object, "y/z")!
    expect(encoder.encodePrepared([{ field: x, value: 42 }, { field: y, value: 7.5 }])).toEqual(normal.encode([
      { op: "replace", path: "/cars/0/x", value: 42 },
      { op: "replace", path: "/cars/0/y~1z", value: 7.5 },
    ]))

    const prepend: JsonPatch = { op: "add", path: "/cars/0", value: { x: 9, mode: "idle", "y/z": 8 } }
    expect(encoder.encode(prepend)).toEqual(normal.encode(prepend))
    const mode = encoder.prepareObjectField(object, "mode")!
    expect(encoder.encodePrepared([{ field: mode, value: "drive" }])).toEqual(normal.encode(
      { op: "replace", path: "/cars/1/mode", value: "drive" },
    ))
    encoder.encode({ op: "remove", path: "/cars/1" })
    expect(() => encoder.prepareObjectField(object, "x")).toThrow(/stale/)
    const retained = encoder.prepareObject("/cars/0")!
    encoder.reset(initial())
    expect(() => encoder.prepareObjectField(retained, "x")).toThrow(/stale/)
  })

  test("validates foreign, absent and non-scalar writes and recovers after a partial frame", () => {
    const encoder = new PatchEncoder({ types })
    const other = new PatchEncoder({ types })
    encoder.reset(initial())
    other.reset(initial())
    const field = encoder.prepareField("/cars/0/x")!
    expect(other.prepareField("/cars")).toBeUndefined()
    expect(() => other.encodePrepared([{ field, value: 3 }])).toThrow(/foreign/)
    const forged = {} as PreparedField
    expect(() => encoder.encodePrepared([{ field: forged, value: 1 }])).toThrow(/foreign/)
    expect(() => encoder.encodePrepared([{ field, value: undefined as unknown as PreparedValue }])).toThrow(/defined scalar/)
    encoder.encode({ op: "replace", path: "/cars/0/x", value: { nested: true } })
    expect(() => encoder.encodePrepared([{ field, value: 31 }])).toThrow(/non-scalar/)
    encoder.encode({ op: "remove", path: "/cars/0/x" })
    expect(() => encoder.encodePrepared([{ field, value: 31 }])).toThrow(/non-scalar/)
    encoder.encode({ op: "add", path: "/cars/0/x", value: 41 })
    expect(() => encoder.encodePrepared([{ field, value: 53 }, { field: forged, value: 1 }])).toThrow(/foreign/)
    expect(() => encoder.encodePrepared([{ field, value: 54 }])).toThrow(/half-updated/)
    encoder.reset(initial())
    expect(() => encoder.encodePrepared([{ field: encoder.prepareField("/cars/0/x")!, value: 55 }])).not.toThrow()
  })
})

test("validates preparation across session lifecycle and keeps scalar bytes", () => {
  const options = { types: { Root: ["value"] }, sessionCheck: true }
  const encoder = new PatchEncoder(options)
  const normal = new PatchEncoder(options)
  expect(() => encoder.prepareField("/value")).toThrow(/healthy/)
  expect(() => encoder.encodePrepared([])).toThrow(/no session/)
  encoder.reset(0)
  expect(() => encoder.prepareField("/value")).toThrow(/scalar root/)
  expect(encoder.prepareObject("")).toBeUndefined()
  encoder.reset({ value: 0 })
  normal.reset({ value: 0 })
  expect(() => encoder.prepareField(1 as unknown as string)).toThrow(/string/)
  expect(() => encoder.prepareObject(1 as unknown as string)).toThrow(/string/)
  expect(() => encoder.encodeValue({ toJSON: () => encoder.prepareField("/value") })).toThrow(/running/)
  const decoder = new PatchDecoder()
  const replica = decoder.bindState<{ value: boolean | null }>(encoder.reset({ value: 0 }))
  const field = encoder.prepareObjectField(encoder.prepareObject("")!, "value")!
  for (const value of [true, false, null]) {
    const bytes = encoder.encodePrepared([{ field, value }])
    const ordinary = normal.encode({ op: "replace", path: "/value", value })
    expect(bytes.subarray(1)).toEqual(ordinary.subarray(1))
    decoder.applyBound(bytes)
    expect(replica.value).toBe(value)
  }
})
