import { describe, expect, test } from "vite-plus/test"
import { PatchDecoder, PatchEncoder, PatchpackError, type JsonPatch } from "../src/index"
import { changes, types, options, paths, world } from "../bench/fixtures/changes"

const word = (i: number) => i | (128 << 16) | (255 << 24)
const moves = (i: number) => Uint32Array.of(word(i))
function fixture(size = 16) {
  const enc = new PatchEncoder({ types, sessionCheck: true })
  const dec = new PatchDecoder()
  const bound = new PatchDecoder()
  const regular = new PatchDecoder()
  const snapshot = enc.reset(world(size))
  const state = bound.bindState<ReturnType<typeof world>>(snapshot)
  dec.decodeState(snapshot)
  regular.decodeState(snapshot)
  function edit(...patches: JsonPatch[]) {
    const packet = enc.encode(patches)
    expect(dec.decode(packet)).toEqual(patches)
    expect(regular.decode(packet)).toEqual(patches)
    bound.applyBound(packet)
  }
  return { enc, dec, bound, state, regular, edit }
}

describe("incremental byte pairs", () => {
  test("all structural changes preserve ordered bytes, live indices and bound replay", () => {
    const size = 16
    const { enc, dec, regular, bound, edit, state } = fixture(size)
    const list = paths(size)
    let tx = enc.createBytePairs(options),
      rx = dec.createBytePairs(options)
    function register(i: number) {
      tx.register(i, list[i])
      rx.register(i, list[i])
    }
    const out = new Uint32Array(4)
    list.forEach((_, i) => register(i))
    let tick = 1
    for (const { edits, action } of changes) {
      const guest = size + 1
      const previous = list[guest] ? tx.encode(moves(guest), tick) : null
      edit(...edits)
      if (action === "leave" || action === "refresh") {
        expect(() => tx.encode(moves(guest), tick)).toThrow(PatchpackError)
        expect(() => rx.decodeInto(previous!, out)).toThrow(PatchpackError)
      }
      if (action === "squad") {
        expect(() => tx.encode(moves(size), tick)).toThrow(PatchpackError)
        register(size)
      }
      if (action === "leave") list.pop()
      if (action === "join") list.push("/units/guest")
      if (action === "join" || action === "refresh") register(guest)
      if (action === "shift") list[size] = "/squad/1"
      if (action === "restore") list[size] = "/squad/0"
      if (action === "prefix") {
        expect(() => tx.encode(moves(0), tick)).toThrow(/Stale/)
        expect(() => rx.decodeInto(new Uint8Array(), out)).toThrow(/Stale/)
        tx = enc.createBytePairs(options)
        rx = dec.createBytePairs(options)
        list.forEach((_, i) => register(i))
      }
      const indices = [size, 0, list.length - 1, 0]
      const input = Uint32Array.from(indices, word)
      const patches: JsonPatch[] = [{ op: "replace", path: options.prefix, value: tick }]
      for (const i of indices) {
        patches.push(
          { op: "replace", path: list[i] + "/x", value: 128 },
          { op: "replace", path: list[i] + "/y", value: 255 },
        )
      }
      const packet = tx.encode(input, tick)
      expect(packet).toEqual(enc.encode(patches))
      expect(rx.decodeInto(packet, out)).toBe(input.length)
      expect(rx.prefixValue).toBe(tick++)
      expect(out).toEqual(input)
      expect(regular.decode(packet)).toEqual(patches)
      const keys: unknown[] = []
      bound.applyBound(packet, (_, key) => keys.push(key))
      expect(keys).toEqual(["tick", "x", "y", "x", "y", "x", "y", "x", "y"])
      expect(state.squad.at(-1)?.x).toBe(128)
    }
  })

  test("unregister, sparse growth, remap, duplicate protection, disposal and reset", () => {
    const { enc, dec, bound } = fixture()
    const fields = ["x", "y"] as const
    const tx = enc.createBytePairs({ fields }),
      rx = dec.createBytePairs({ fields })
    expect(() => bound.createBytePairs(options)).toThrow(/Bound/)
    expect(() => new PatchDecoder().createBytePairs(options)).toThrow(/snapshot/)
    expect(() => new PatchEncoder().createBytePairs(options)).toThrow()
    for (const i of [-1, 0.5, 65536]) expect(() => tx.register(i, "/units/u0")).toThrow()
    tx.register(0, "/units/u0")
    tx.register(65535, "/units/u15")
    rx.register(2, "/units/u15")
    const out = new Uint32Array(1)
    const frame = tx.encode(moves(65535))
    expect(rx.decodeInto(frame, out)).toBe(1)
    expect(out).toEqual(moves(2))
    expect(() => tx.register(0, "/units/u1")).toThrow()
    expect(() => tx.register(1, "/units/u0")).toThrow()
    expect(() => tx.register(1, "/extra")).toThrow()
    expect(() => tx.register(1, "/absent")).toThrow()
    expect(() => tx.encode(moves(1))).toThrow()
    rx.unregister(2)
    rx.unregister(2)
    rx.unregister(400)
    expect(() => rx.decodeInto(frame, out)).toThrow()
    rx.register(10, "/units/u15")
    rx.decodeInto(frame, out)
    expect(out).toEqual(moves(10))
    tx.unregister(65535)
    expect(() => tx.encode(moves(65535))).toThrow()
    tx.dispose()
    tx.dispose()
    expect(() => tx.register(2, "/units/u1")).toThrow(/disposed/)
    const other = enc.createBytePairs(options)
    dec.decodeState(enc.reset(world(16)))
    expect(() => other.register(2, "/units/u1")).toThrow(/Stale/)
    expect(() => rx.decodeInto(frame, out)).toThrow(/Stale/)
  })

  test("only the affected fields and descendants expire, even on immediate restoration", () => {
    const { enc, dec, edit } = fixture()
    const xy = enc.createBytePairs(options)
    const yh = enc.createBytePairs({ fields: ["y", "hp"] })
    const rx = dec.createBytePairs(options)
    for (const plan of [xy, yh, rx]) {
      plan.register(0, "/units/u0")
      plan.register(1, "/squad/0")
    }
    const packet = xy.encode(moves(0), 7)
    edit({ op: "remove", path: "/units/u0/x" }, { op: "add", path: "/units/u0/x", value: 8 })
    expect(() => xy.encode(moves(0), 8)).toThrow()
    expect(() => rx.decodeInto(packet, new Uint32Array(1))).toThrow()
    expect(yh.encode(moves(0)).length).toBeGreaterThan(0)
    edit({ op: "replace", path: "/units", value: world(16).units })
    expect(() => yh.encode(moves(0))).toThrow()
    rx.decodeInto(xy.encode(moves(1), 8), new Uint32Array(1))
    edit({ op: "remove", path: options.prefix })
    expect(() => xy.encode(moves(1), 9)).toThrow(/Stale/)
    expect(yh.encode(moves(1)).length).toBeGreaterThan(0)
    expect(() => enc.encode({ op: "add", path: "/squad/0/unknown", value: 1 })).toThrow()
    expect(() => enc.encode({ op: "replace", path: "", value: {} })).toThrow()
  })

  test("registration respects reentrancy and failed sessions", () => {
    const { enc, dec } = fixture()
    const tx = enc.createBytePairs(options),
      rx = dec.createBytePairs(options)
    const config = {
      get fields() {
        expect(() => rx.register(0, "/units/u0")).toThrow(/Cannot decode/)
        return options.fields
      },
    }
    dec.createBytePairs(config).dispose()
    const packet = enc.encode({ op: "replace", path: "/units/u0/x", value: 2 })
    expect(() => dec.decode(packet.slice(0, -1))).toThrow()
    expect(() => rx.register(1, "/units/u1")).toThrow(/snapshot/)
    expect(() =>
      enc.encode({
        op: "add",
        path: "/extra/fail",
        value: {
          toJSON() {
            tx.register(0, "/units/u0")
          },
        },
      }),
    ).toThrow(/Cannot prepare/)
  })
})
