import { describe, expect, test } from "vite-plus/test"
import { PatchDecoder, PatchEncoder, PatchpackError } from "../src/index"
import type { BytePairOptions, JsonPatch } from "../src/index"

const types = { Root: ["units", "tick"], Unit: ["x", "y", "hp"] }
const options = {
  paths: ["/units/a~1b", "/units/c"],
  fields: ["x", "y"],
  prefix: "/tick",
} as const
const state = () => ({ units: { "a/b": { x: 1, y: 2 }, c: { x: 3, y: 4 } }, tick: 0 })
const word = (i: number, x: number, y: number) => i | (x << 16) | (y << 24)
const replace = (path: string, value: number): JsonPatch => ({ op: "replace", path, value })

describe("packed byte pairs", () => {
  test("matches ordinary patches, retains order, works with bound listeners and keeps outputs independent", () => {
    const encoder = new PatchEncoder({ types, sessionCheck: true })
    const reader = new PatchDecoder()
    const ordinary = new PatchDecoder()
    const bound = new PatchDecoder()
    const snapshot = encoder.reset(state())
    reader.decodeState(snapshot)
    ordinary.decodeState(snapshot)
    const replica = bound.bindState<ReturnType<typeof state>>(snapshot)
    const send = encoder.prepareBytePairs(options)
    const receive = reader.prepareBytePairs(options)
    expect(() => bound.prepareBytePairs(options)).toThrow(/Bound/)
    for (const tick of [0, 127, 128, 16384, 0xfffffff]) {
      const records = Uint32Array.of(word(1, 128, 127), word(0, 0, 255), word(0, 255, 0))
      const patches = [
        replace("/tick", tick),
        replace("/units/c/x", 128),
        replace("/units/c/y", 127),
        replace("/units/a~1b/x", 0),
        replace("/units/a~1b/y", 255),
        replace("/units/a~1b/x", 255),
        replace("/units/a~1b/y", 0),
      ]
      const frame = send.encode(records, tick)
      const reference = encoder.encode(patches)
      const bytes = Buffer.alloc(send.maxBytes(records.length))
      const n = send.encodeInto(records, bytes, tick)
      expect(bytes.subarray(0, n)).toEqual(Buffer.from(reference))
      expect(frame).toEqual(reference)
      expect(ordinary.decode(frame)).toEqual(patches)
      const keys: unknown[] = []
      bound.applyBound(frame, (_, key) => keys.push(key))
      expect(keys).toEqual(["tick", "x", "y", "x", "y", "x", "y"])
      expect(replica.units["a/b"]).toEqual({ x: 255, y: 0 })
      const output = new Uint32Array(3)
      expect(receive.decodeInto(bytes.subarray(0, n), output)).toBe(3)
      expect(receive.prefixValue).toBe(tick)
      expect(output).toEqual(records)
      bytes[0] ^= 1
      expect(() => receive.decodeInto(bytes.subarray(0, n), output)).toThrow(/session/)
      expect(frame).toEqual(reference)
    }
  })

  test("large maps, three-byte IDs, wide values and ordinary parser fallback", () => {
    const encoder = new PatchEncoder({ types })
    const decoder = new PatchDecoder()
    const units = Object.fromEntries(
      Array.from({ length: 16400 }, (_, i) => ["u" + i, { x: 0, y: 0 }]),
    )
    const paths = ["/units/u130", "/units/u16399"]
    const layout = { paths, fields: options.fields }
    decoder.decodeState(encoder.reset({ units, tick: 1 }))
    const send = encoder.prepareBytePairs(layout)
    const receive = decoder.prepareBytePairs(layout)
    const words = Uint32Array.of(word(0, 255, 128), word(1, 127, 7))
    const bytes = send.encode(words)
    const batch = paths.flatMap((p, i) => [
      replace(p + "/x", i ? 127 : 255),
      replace(p + "/y", i ? 7 : 128),
    ])
    const prepared = batch.map((p) => ({
      field: encoder.prepareField(p.path)!,
      value: (p as { value: number }).value,
    }))
    expect(encoder.encodePrepared(prepared)).toEqual(bytes)
    const out = new Uint32Array(2)
    expect(receive.decodeInto(bytes, out)).toBe(2)
    expect(out).toEqual(words)
    expect(decoder.decode(bytes)).toEqual(batch)
    const mixed = [
      replace(paths[0] + "/x", 4),
      replace(paths[0] + "/y", 256),
      replace(paths[0] + "/x", 2),
    ]
    expect(decoder.decode(encoder.encode(mixed))).toEqual(mixed)
    const add = { op: "add", path: "/units/new", value: { x: 0, y: 0 } } as const
    decoder.decode(encoder.encode(add))
    expect(() => receive.decodeInto(bytes, out)).toThrow(/Stale/)
    expect(() => send.encode(words)).toThrow(/Stale/)
    decoder.prepareBytePairs({ paths: [add.path], fields: options.fields })
  })

  test("remaps receiver indices and preserves the previous prefix on failure", () => {
    const encoder = new PatchEncoder({ types })
    const decoder = new PatchDecoder()
    decoder.decodeState(encoder.reset(state()))
    const tx = encoder.prepareBytePairs(options)
    const rx = decoder.prepareBytePairs({ ...options, paths: [...options.paths].reverse() })
    const out = new Uint32Array(64)
    for (let count = 0; count <= out.length; count++) {
      const input = Uint32Array.from({ length: count }, (_, i) =>
        word(i & 1, (i * 13 + count) & 255, (i * 67) & 255),
      )
      const packet = tx.encode(input, count)
      expect(rx.decodeInto(packet, out)).toBe(count)
      expect(out.slice(0, count)).toEqual(input.map((value) => value ^ 1))
    }
    const mixed = [replace("/tick", 100), replace("/units/c/x", -1)]
    const frame = encoder.encode(mixed)
    expect(() => rx.decodeInto(frame, out)).toThrow(PatchpackError)
    expect(rx.prefixValue).toBe(64)
    expect(decoder.decode(frame)).toEqual(mixed)
  })

  test("handles empty batches, same parent prefix, reordered fields and reset", () => {
    const e = new PatchEncoder({ types }),
      d = new PatchDecoder()
    const layout = { paths: [""], fields: ["y", "x"] } as const
    expect(() => e.prepareBytePairs(layout)).toThrow()
    expect(() => d.prepareBytePairs(layout)).toThrow()
    d.decodeState(e.reset({ x: 1, y: 1, hp: 1 }))
    const tx = e.prepareBytePairs(layout),
      rx = d.prepareBytePairs(layout)
    expect(rx.decodeInto(tx.encode(new Uint32Array()), new Uint32Array())).toBe(0)
    expect(rx.prefixValue).toBeUndefined()
    const withPrefix = { ...layout, prefix: "/hp" }
    const a = e.prepareBytePairs(withPrefix),
      b = d.prepareBytePairs(withPrefix)
    const input = Uint32Array.of(word(0, 10, 20))
    const frame = a.encode(input, 7)
    expect(frame).toEqual(e.encode([replace("/hp", 7), replace("/y", 10), replace("/x", 20)]))
    const result = new Uint32Array(1)
    expect(b.decodeInto(frame, result)).toBe(1)
    expect(result).toEqual(input)
    d.decodeState(e.reset({ x: 1, y: 1 }))
    expect(() => tx.encode(input)).toThrow(/Stale/)
    expect(() => rx.decodeInto(frame, result)).toThrow(/Stale/)
  })

  test("refuses ambiguous layouts, missing fields, containers and unaddressable slots", () => {
    const types = {
      A: ["x", "y", "a"],
      B: ["b", "y", "x"],
      C: ["x", "c", "y"],
      D: [...Array.from({ length: 15 }, (_, i) => "f" + i), "x", "y"],
    }
    const e = new PatchEncoder({ types })
    e.reset(1)
    expect(() => e.prepareBytePairs(null as unknown as BytePairOptions)).toThrow(PatchpackError)
    expect(() => e.prepareBytePairs(options)).toThrow()
    e.reset({
      a: { x: 1, y: 2, a: 1 },
      b: { x: 1, y: 1, b: 2 },
      c: { x: 1, y: 2, c: 1 },
      d: { x: 1, y: 1, f0: 1 },
      missing: { x: 0 },
      nested: { x: {}, y: 1 },
      other: { x: 1, y: [] },
      scalar: 1,
    })
    for (const paths of [
      [],
      [1],
      ["/a", "/a"],
      ["/scalar"],
      ["/missing"],
      ["/nested"],
      ["/other"],
      ["/a", "/b"],
      ["/a", "/c"],
      ["/d"],
      new Array(65537),
      null,
    ]) {
      expect(() =>
        e.prepareBytePairs({ paths, fields: options.fields } as BytePairOptions),
      ).toThrow(PatchpackError)
    }
    for (const fields of [
      null,
      ["x"],
      ["x", "x"],
      ["bad", "y"],
      ["x", "bad"],
      ["f0", "y"],
      ["x", "f0"],
    ]) {
      expect(() =>
        e.prepareBytePairs({ paths: ["/d"], fields } as unknown as BytePairOptions),
      ).toThrow(PatchpackError)
    }
    for (const prefix of [2, "/scalar", "/nested/x", "/d/x"]) {
      expect(() =>
        e.prepareBytePairs({ paths: ["/a"], fields: options.fields, prefix } as BytePairOptions),
      ).toThrow(PatchpackError)
    }
  })

  test("rejects invalid buffers, indices, counts, prefixes and frames, then permits retry", () => {
    const e = new PatchEncoder({ types }),
      d = new PatchDecoder()
    d.decodeState(e.reset(state()))
    const config = { paths: options.paths, fields: options.fields }
    const tx = e.prepareBytePairs(config),
      rx = d.prepareBytePairs(config)
    const header = e.prepareBytePairs(options),
      read = d.prepareBytePairs(options)
    const out = new Uint32Array(1),
      small = new Uint8Array(1)
    for (const n of [-1, 0.5, 2 ** 32]) expect(() => tx.maxBytes(n)).toThrow()
    for (const n of [undefined, -1, 2 ** 28]) expect(() => header.encode(out, n)).toThrow()
    expect(() => tx.encode(out, 7)).toThrow()
    expect(() => tx.encode(Uint32Array.of(2))).toThrow()
    expect(() => tx.encodeInto(out, small)).toThrow()
    expect(() => tx.encodeInto(out, new Uint8Array(out.buffer))).toThrow()
    expect(() => tx.encodeInto(out, out as unknown as Uint8Array)).toThrow()
    expect(() => tx.encode(small as unknown as Uint32Array)).toThrow()
    const detached = new Uint32Array(2)
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    expect(() => tx.encode(detached)).toThrow(PatchpackError)
    const bytes = tx.encode(Uint32Array.of(word(0, 128, 255)))
    expect(() => rx.decodeInto(bytes, new Uint32Array())).toThrow()
    for (let i = 1; i < bytes.length; i++)
      expect(() => rx.decodeInto(bytes.slice(0, i), out)).toThrow()
    for (const message of [
      [33, 2],
      [32, 99],
      [32, 128, 0],
      [32, 2, 197, 1, 1],
      [32, 2, 128],
      [32, 2, 7, 48],
      [32, 2, 7, 49, 128],
      [32, 2, 7, 49, 197, 0, 1],
      [32, 2, 7, 49, 197, 128, 2],
      [32, 2, 7, 49],
    ]) {
      expect(() => rx.decodeInto(Uint8Array.from(message), out)).toThrow(PatchpackError)
    }
    for (const message of [[32], [33, 1], [33, 0, 128], [33, 0, 197, 128, 128, 128, 128, 1]]) {
      expect(() => read.decodeInto(Uint8Array.from(message), out)).toThrow()
    }
    expect(rx.decodeInto(bytes, out)).toBe(1)
    expect(() => d.decode(Uint8Array.of(32, 128, 0, 1))).toThrow()
  })
})
