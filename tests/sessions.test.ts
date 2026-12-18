import { describe, test, expect, vi } from "vite-plus/test"

import { PatchEncoder, PatchDecoder, PatchPack } from "../src/index"
import { setEpochSource } from "../src/encoder"
import { hex, errorOf, internals } from "./helpers"

// Sessions: declarations, epochs and the deprecated PatchPack wrapper.
// Regression tests, named by the behaviour they pin.

const h = (s: string): string => s.replace(/\s/g, "")

describe("sessions and declarations", () => {
  test("types:false with other declarations on the decoder", () => {
    const enc = new PatchEncoder({ types: { P: ["x", "y"] }, strings: ["on", "off"] })
    const state = { p: { x: 1, y: 2 }, s: "on" }
    const snap = enc.reset(state, { types: false })
    errorOf(() => new PatchDecoder({ types: { P: ["y", "x"] }, strings: ["on", "off"] }).decodeState(snap), "OUT_OF_SYNC")
    errorOf(() => new PatchDecoder({ types: { P: ["x", "y"] }, strings: ["off", "on"] }).decodeState(snap), "OUT_OF_SYNC")
    errorOf(() => new PatchDecoder().decodeState(snap), "OUT_OF_SYNC")
    // type names do not matter (minified class names), props and strings do
    expect(new PatchDecoder({ types: { Q: ["x", "y"] }, strings: ["on", "off"] }).decodeState(snap)).toStrictEqual(state)
  })

  test("sessionCheck: a decoder that missed a reset rejects the new session's patches", () => {
    const enc = new PatchEncoder({ sessionCheck: true })
    // a fixed start, so that the bytes do not depend on the random first epoch
    internals(enc).epoch = 7
    const dec = new PatchDecoder()
    dec.decodeState(enc.reset({ a: { k: 1 }, b: { k: 2 } }))
    expect(dec.decode(enc.encode({ op: "replace", path: "/a/k", value: 3 }))).toStrictEqual([{ op: "replace", path: "/a/k", value: 3 }])
    enc.reset({ b: { k: 2 }, a: { k: 1 } })
    const msg = enc.encode({ op: "replace", path: "/a/k", value: 9 })
    expect(errorOf(() => dec.decode(msg), "OUT_OF_SYNC").message).toContain("request a new snapshot")
    const late = new PatchDecoder()
    late.decodeState(enc.snapshot({ b: { k: 2 }, a: { k: 9 } }))
    expect(late.decode(enc.encode({ op: "replace", path: "/a/k", value: 10 }))).toStrictEqual([{ op: "replace", path: "/a/k", value: 10 }])
    errorOf(() => late.decode(enc.reset({})), "MALFORMED") // a snapshot passed to decode
    // without sessionCheck the old client decodes against the wrong schema: that is what the option is for
    const plain = new PatchEncoder()
    const old = new PatchDecoder()
    old.decodeState(plain.reset({ a: { k: 1 }, b: { k: 2 } }))
    plain.reset({ b: { k: 2 }, a: { k: 1 } })
    expect(old.decode(plain.encode({ op: "replace", path: "/a/k", value: 9 }))).toStrictEqual([{ op: "replace", path: "/b/k", value: 9 }])
  })
})

describe("session epochs", () => {
  /** a new encoder whose first random byte is `b` */
  const encoderWith = (b: number): PatchEncoder => {
    const random = vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => { (a as Uint8Array)[0] = b; return a })
    try {
      return new PatchEncoder({ sessionCheck: true })
    } finally {
      random.mockRestore()
    }
  }

  test("the first epoch of an encoder is random: a restarted server's patches are rejected", () => {
    const a = encoderWith(10)
    const client = new PatchDecoder()
    client.decodeState(a.reset({ users: { alice: { score: 1 } }, log: [] }))
    const b = encoderWith(20) // the restarted server; the client missed its snapshot
    b.reset({ users: { bob: { score: 5 } }, log: [] })
    const m = b.encode({ op: "replace", path: "/users/bob/score", value: 6 })
    expect(errorOf(() => client.decode(m), "OUT_OF_SYNC").message).toContain("another session")
    // real random starts differ (two equal bytes in 32 encoders: 1 in 256 per pair, all equal: never)
    const starts = new Set(Array.from({ length: 32 }, () => internals(new PatchEncoder()).epoch))
    expect(starts.size).toBeGreaterThan(1)
  })

  test("the epoch byte is compared on all 8 bits", () => {
    const client = new PatchDecoder()
    client.decodeState(encoderWith(0).reset({ a: 1 })) // epoch 1
    const other = encoderWith(128) // epoch 129: the same low 7 bits
    other.reset({ a: 1 })
    errorOf(() => client.decode(other.encode({ op: "replace", path: "/a", value: 2 })), "OUT_OF_SYNC")
    const late = new PatchDecoder()
    late.decodeState(other.snapshot({ a: 2 }))
    expect(late.decode(other.encode({ op: "replace", path: "/a", value: 3 }))).toStrictEqual([{ op: "replace", path: "/a", value: 3 }])
  })

  test("a snapshot without flag 256 ends the previous session's epoch", () => {
    const dec = new PatchDecoder()
    dec.decodeState(encoderWith(5).reset({ a: 1 }))
    const plain = new PatchEncoder()
    dec.decodeState(plain.reset({ a: 1 }))
    expect(dec.decode(plain.encode({ op: "replace", path: "/a", value: 2 }))).toStrictEqual([{ op: "replace", path: "/a", value: 2 }])
  })

  test("epoch 0 is checked too: a patch of another epoch is OUT_OF_SYNC", () => {
    // flags 256, epoch 0, the root map {}: hand-made, since an encoder's first epoch is at least 1
    const dec = new PatchDecoder()
    expect(dec.decodeState(new Uint8Array([0xf0, 0x80, 0x02, 0x00, 0xd0]))).toStrictEqual({})
    expect(errorOf(() => dec.decode(new Uint8Array([0x01])), "OUT_OF_SYNC").message).toContain("another session")
    expect(dec.decode(new Uint8Array([0x00]))).toStrictEqual([])
  })

  test("setEpochSource(undefined) restores random starting epochs", () => {
    setEpochSource(() => 7)
    try {
      expect(internals(new PatchEncoder()).epoch).toBe(7)
    } finally {
      setEpochSource(undefined)
    }
    // all 32 equal by chance: 1 in 256^31
    const starts = new Set(Array.from({ length: 32 }, () => internals(new PatchEncoder()).epoch))
    expect(starts.size).toBeGreaterThan(1)
  })

  test("without crypto.getRandomValues the start comes from Math.random", () => {
    vi.stubGlobal("crypto", undefined)
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5)
    try {
      expect(internals(new PatchEncoder()).epoch).toBe(128)
    } finally {
      random.mockRestore()
      vi.unstubAllGlobals()
    }
    expect(typeof crypto.getRandomValues).toBe("function")
  })
})

describe("an epoch whose low byte is the snapshot tag 0xF0 is skipped", () => {
  test("a patch message never starts with 0xF0, so decode still tells a snapshot passed to it", () => {
    for (const start of [0xee, 0x1ee]) {
      setEpochSource(() => start)
      try {
        const enc = new PatchEncoder({ sessionCheck: true })
        const dec = new PatchDecoder()
        const state = { a: [1, 2, 3] }
        dec.decodeState(enc.reset(state)) // epoch start + 1 (low byte 0xEF)
        expect(internals(enc).epoch & 0xff).toBe(0xef)
        const snapshot = enc.reset(state) // start + 2 has low byte 0xF0: start + 3
        expect(internals(enc).epoch).toBe(start + 3)
        dec.decodeState(snapshot)
        const message = enc.encode({ op: "remove", path: "/a/0" })
        expect(message[0]).toBe(0xf1)
        expect(dec.decode(message)).toStrictEqual([{ op: "remove", path: "/a/0" }])
        for (const s of [enc.snapshot({ a: [2, 3] }), enc.reset({ a: [2, 3] })]) {
          expect(errorOf(() => dec.decode(s), "MALFORMED").message).toBe("Cannot decode patch: the message is a snapshot (decode it with decodeState)")
        }
      } finally {
        setEpochSource(undefined)
      }
    }
  })
})

describe("session epochs above 255", () => {
  test("patch messages carry the low byte of the epoch, and the decoder compares the low byte", () => {
    setEpochSource(() => 255)
    try {
      const enc = new PatchEncoder({ sessionCheck: true })
      const dec = new PatchDecoder()
      // epoch 256: varint 80 02 in the snapshot, byte 00 in patches
      const snapshot = enc.reset({ a: 1 })
      // f0, flags 336 (256 | 64 | 16), body length 3, epoch 256, body { a: 1 }, pool "a"
      expect(hex(snapshot)).toBe(h("f0 d002 03 8002 d1 04 01 61"))
      dec.decodeState(snapshot)
      const message = enc.encode({ op: "replace", path: "/a", value: 2 })
      expect(hex(message)).toBe("00200002")
      expect(dec.decode(message)).toStrictEqual([{ op: "replace", path: "/a", value: 2 }])
    } finally {
      setEpochSource(undefined)
    }
  })
})

describe("the deprecated PatchPack wrapper", () => {
  test("encodeState of a state that no longer matches the session starts a new one (0.4 rebuilt its schema)", () => {
    class Client { constructor (public name: string, public info = "") {} }
    const server = new PatchPack({ Client })
    const client = new PatchPack({ Client })
    expect(client.decodeState<{ c: Client[] }>(server.encodeState({ c: [new Client("a")] }))).toStrictEqual({ c: [{ name: "a", info: "" }] })
    const changed = { c: [new Client("a"), new Client("b")], x: 1 }
    expect(client.decodeState(server.encodeState(changed))).toStrictEqual({ c: [{ name: "a", info: "" }, { name: "b", info: "" }], x: 1 })
    expect(client.decodePatch(server.encodePatch({ op: "replace", path: "/x", value: 2 }))).toStrictEqual({ op: "replace", path: "/x", value: 2 })
    // updateSchema false: a read-only snapshot, which throws
    expect(() => server.encodeState({ y: 1 }, true, false)).toThrow(expect.objectContaining({ code: "OUT_OF_SYNC" }))
    // a poisoned encoder (and other errors pass through)
    expect(() => server.encodePatch({ op: "add", path: "/z", value: [1n] })).toThrow(expect.objectContaining({ code: "UNSUPPORTED" }))
    expect(client.decodeState(server.encodeState({ y: 1 }))).toStrictEqual({ y: 1 })
    expect(() => server.encodeState({ y: 2n })).toThrow(expect.objectContaining({ code: "UNSUPPORTED" }))
  })
})

describe("the deprecated PatchPack wrapper keeps or restarts its session", () => {
  test("an error that is not a divergence (bigint) passes through and keeps the session", () => {
    const server = new PatchPack()
    const client = new PatchPack()
    client.decodeState(server.encodeState({ x: 1 }))
    errorOf(() => server.encodeState({ x: 1n }), "UNSUPPORTED")
    expect(client.decodePatch(server.encodePatch({ op: "replace", path: "/x", value: 2 }))).toStrictEqual({ op: "replace", path: "/x", value: 2 })
  })

  test("a session too sparse for a late-join snapshot (LIMIT) restarts", () => {
    const N = 70000
    const server = new PatchPack()
    const state: { keep: Record<string, object>, l: object[] } = { keep: {}, l: Array.from({ length: N }, () => ({})) }
    server.encodeState(state)
    server.encodePatch({ op: "add", path: "/keep/z", value: {} }) // the highest id, above the items
    for (let i = N - 1; i > 0; i--) { server.encodePatch({ op: "remove", path: `/l/${i}` }) }
    state.keep["z"] = {}
    state.l = [{}]
    const client = new PatchPack()
    expect(client.decodeState(server.encodeState(state))).toStrictEqual(state)
    expect(client.decodePatch(server.encodePatch({ op: "add", path: "/keep/y", value: 1 }))).toStrictEqual({ op: "add", path: "/keep/y", value: 1 })
  })
})
