// Golden byte vectors of SPEC.md. Every expected hex is derived from SPEC.md by hand (the comment next to it
// decodes the bytes); a test checks that the encoder writes exactly these bytes and that the decoder reads them
// back (values compared with toStrictEqual, schemas with compareSchema).

import { describe, test, expect, vi } from "vitest"

import { PatchEncoder, PatchDecoder, PatchpackError, encodeValue, decodeValue, type JsonPatch, type EncoderOptions } from "../index"
import { readFileSync } from "node:fs"
import { MAX_COMPILED_PROPS, MAX_COMPILED_PEER_JSON, MAX_CACHED, MAX_CACHED_PER_TABLE, MAX_CACHED_PER_PEER_TABLE, MAX_CACHED_FOR_PEERS, DEFAULT_MAX_ARRAY_LENGTH, CHUNK } from "../src/limits"
import { MAX_DEPTH, DEFAULT_MAX_KEYS } from "../src/codec/tags"
import { bytes, hex, varint, compareSchema, keysOf, liveKeys } from "./helpers"

const h = (s: string): string => s.replace(/\s/g, "")
const utf8 = (s: string): string => Buffer.from(s, "utf8").toString("hex")

/** an encoder and a decoder that joined with its reset snapshot */
const pair = (state: unknown, options: EncoderOptions = {}) => {
  const enc = new PatchEncoder(options)
  const dec = new PatchDecoder({ codegen: options.codegen })
  const snapshot = enc.reset(state)
  dec.decodeState(snapshot)
  return { enc, dec, snapshot }
}

/** encodes a patch (or batch), checks the bytes, decodes them and checks the decoded patches and the schemas */
const vector = (
  s: { enc: PatchEncoder, dec: PatchDecoder },
  patch: JsonPatch | JsonPatch[],
  expected: string,
  decoded?: JsonPatch[],
) => {
  const msg = s.enc.encode(patch)
  expect(hex(msg)).toBe(h(expected))
  expect(s.dec.decode(bytes(expected))).toStrictEqual(decoded ?? (Array.isArray(patch) ? patch : [patch]))
  compareSchema(s.enc, s.dec, expected)
}

const fnv1a = (b: Uint8Array): number => {
  let x = 0x811c9dc5
  for (const c of b) { x = Math.imul(x ^ c, 0x01000193) }
  return x >>> 0
}
const le32 = (v: number): string => Buffer.from(new Uint32Array([v]).buffer).toString("hex")

describe("snapshot flags", () => {
  test("no flags: an empty pool sets no flag 16, trivial ids set no flag 8", () => {
    // f0, flags 0; body: array of 2 (b2), 1, 2
    const { enc, dec, snapshot } = pair([1, 2])
    expect(hex(snapshot)).toBe("f000b20102")
    expect(new PatchDecoder().decodeState(bytes("f000b20102"))).toStrictEqual([1, 2])
    compareSchema(enc, dec, "array")
    // a primitive root: f0 00, then the value
    expect(hex(new PatchEncoder().reset(5))).toBe("f00005")
    expect(new PatchDecoder().decodeState(bytes("f00005"))).toBe(5)
  })

  test("flag 64 (literal keys enter the key table) with flag 16 (pool)", () => {
    // f0, flags 80 (16 | 64), body length 3; body: map of 1 slot (d1), literal key of 1 unit (token (1 + 1) * 2 = 4),
    // value 1; pool "a"
    const { enc, dec, snapshot } = pair({ a: 1 })
    expect(hex(snapshot)).toBe("f05003d1040161")
    expect(new PatchDecoder().decodeState(bytes("f05003d1040161"))).toStrictEqual({ a: 1 })
    expect(liveKeys(keysOf(dec))).toBe('0:"a":1')
    compareSchema(enc, dec, "flag 64")
    // the second "a" is already in the table: token 1 (entry 0); the pool holds the first "a" only
    const nested = pair({ a: { a: 1 } })
    expect(hex(nested.snapshot)).toBe(h("f0 50 05 d1 04 d1 01 01 61"))
    expect(liveKeys(keysOf(nested.dec))).toBe('0:"a":2')
    compareSchema(nested.enc, nested.dec, "nested")
  })

  test("flag 1 (types)", () => {
    // f0, flags 1; types: T = 1, "P", P = 2, "x", "y"; body: typed 0 (a0), 1, 2
    const { enc, dec, snapshot } = pair({ x: 1, y: 2 }, { types: { P: ["x", "y"] } })
    expect(hex(snapshot)).toBe(h("f0 01 01 8150 02 8178 8179 a0 01 02"))
    expect(new PatchDecoder().decodeState(snapshot)).toStrictEqual({ x: 1, y: 2 })
    compareSchema(enc, dec, "flag 1")
  })

  test("flag 2 (declared strings), the longest declared string included", () => {
    // f0, flags 18 (2 | 16), body length 6; strings: S = 2, "on", "off"; body: array of 3 (b3), declared 0 (ce 00),
    // declared 1 (ce 01), pooled string of 2 units (82); pool "of"
    const { enc, dec, snapshot } = pair(["on", "off", "of"], { strings: ["on", "off"] })
    expect(hex(snapshot)).toBe(h("f0 12 06 02 826f6e 836f6666 b3 ce00 ce01 82 6f66"))
    expect(new PatchDecoder().decodeState(snapshot)).toStrictEqual(["on", "off", "of"])
    compareSchema(enc, dec, "flag 2")
    // patch values: declared strings by index, other strings inline
    vector({ enc, dec }, { op: "replace", path: "/2", value: "off" }, "22 00 ce01")
    vector({ enc, dec }, { op: "replace", path: "/2", value: "offf" }, "22 00 84 6f666666")
  })

  test("flag 128 (fingerprint) instead of types and strings with types: false", () => {
    const options = { types: { P: ["x", "y"] }, strings: ["on"] }
    const enc = new PatchEncoder(options)
    const state = { x: 1, y: "on" }
    enc.reset(state)
    // fingerprint: FNV-1a over varint T = 1; P = 2, "x", "y"; varint S = 1, "on" (type names left out)
    const print = fnv1a(bytes("01 02 8178 8179 01 826f6e"))
    // f0, flags 128 (varint 80 01), fingerprint (4 bytes LE); body: typed 0, 1, declared 0 (no flag 1, 2 or 16)
    const expected = h(`f0 8001 ${le32(print)} a0 01 ce00`)
    expect(hex(enc.snapshot(state, { types: false }))).toBe(expected)
    expect(hex(new PatchEncoder(options).reset(state, { types: false }))).toBe(expected)
    const dec = new PatchDecoder(options)
    expect(dec.decodeState(bytes(expected))).toStrictEqual(state)
    compareSchema(enc, dec, "flag 128")
    // other declarations: rejected
    expect(() => new PatchDecoder({ types: options.types, strings: ["off"] }).decodeState(bytes(expected)))
      .toThrow(expect.objectContaining({ code: "OUT_OF_SYNC" }))
    expect(() => new PatchDecoder().decodeState(bytes(expected))).toThrow(PatchpackError)
    // strings alone are fingerprinted too: flags 128, fingerprint of T = 0; S = 1, "on"; body: declared 0
    const strings = new PatchEncoder({ strings: ["on"] })
    expect(hex(strings.reset("on", { types: false }))).toBe(h(`f0 8001 ${le32(fnv1a(bytes("00 01 826f6e")))} ce00`))
  })

  test("flags 4 (key table), 8 (explicit ids) and 32 (maxKeys) in a late-join snapshot", () => {
    const { enc, dec, snapshot } = pair({ a: [], b: [] }, { maxKeys: 3 })
    // f0, flags 112 (16 | 32 | 64), body length 5, maxKeys 3; body: map of 2: "a" [], "b" []; pool "ab"
    expect(hex(snapshot)).toBe(h("f0 70 05 03 d2 04 b0 04 b0 6162"))
    // remove /a: code 2, slot 0, parent 0
    vector({ enc, dec }, { op: "remove", path: "/a" }, "40 00")
    // f0, flags 44 (4 | 8 | 32), body length 4, maxKeys 3; key table: K = 1, R = 1, (gap 1, length 1), "b";
    // body: map of 2 slots: a hole (token 0), entry 1 (token 3), empty array; trailer: nextId 3, R = 2,
    // (zigzag 0, 1), (zigzag 2 = +1, 1): node ids 0 and 2
    const expected = h("f0 2c 04 03 01 01 01 01 8162 d2 00 03 b0 03 02 0001 0201")
    expect(hex(enc.snapshot({ b: [] }))).toBe(expected)
    const late = new PatchDecoder()
    expect(late.decodeState(bytes(expected))).toStrictEqual({ b: [] })
    compareSchema(enc, late, "late join")
    // the late joiner follows the next patch: "c" takes the free key id 0, the new array the free node id 1
    vector({ enc, dec: late }, { op: "add", path: "/c", value: [] }, "60 00 04 63 b0")
    expect(dec.decode(bytes("60 00 04 63 b0"))).toStrictEqual([{ op: "add", path: "/c", value: [] }])
    compareSchema(enc, dec, "first client")
  })

  test("flags 8 and 16 together: body length, then trailer length", () => {
    const { enc } = pair({ a: [], b: ["x"] })
    enc.encode({ op: "remove", path: "/a" })
    // f0, flags 28 (4 | 8 | 16), body length 5, trailer length 6; key table: K = 1, R = 1, (1, 1), "b";
    // body: map of 2: hole, entry 1, array of 1 with a pooled string of 1 unit (81); trailer: nextId 3, R = 2,
    // (0, 1), (+1, 1); pool "x"
    const expected = h("f0 1c 05 06 01 01 01 01 8162 d2 00 03 b1 81 03 02 0001 0201 78")
    expect(hex(enc.snapshot({ b: ["x"] }))).toBe(expected)
    const late = new PatchDecoder()
    expect(late.decodeState(bytes(expected))).toStrictEqual({ b: ["x"] })
    compareSchema(enc, late, "late join")
  })

  test("flag 32 with maxKeys 0: no key enters the table", () => {
    // f0, flags 48 (16 | 32), body length 3, maxKeys 0; body: map of 1, literal "a", 1; pool "a"
    const { enc, dec, snapshot } = pair({ a: 1 }, { maxKeys: 0 })
    expect(hex(snapshot)).toBe(h("f0 30 03 00 d1 04 01 61"))
    // a new key stays literal: code 3, parent 0, token 4, "b", value 2
    vector({ enc, dec }, { op: "add", path: "/b", value: 2 }, "60 00 04 62 02")
    vector({ enc, dec }, { op: "add", path: "/b", value: 3 }, "01 00 03")
  })

  test("flag 256 (session epoch) and the epoch byte of patch messages", () => {
    // the first epoch of an encoder is random + 1: here the random byte is 0
    const random = vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => a)
    const enc = new PatchEncoder({ sessionCheck: true })
    random.mockRestore()
    // f0, flags 256 (varint 80 02), epoch 1; body: array of 1, 1
    const first = enc.reset([1])
    expect(hex(first)).toBe(h("f0 8002 01 b1 01"))
    const dec = new PatchDecoder()
    expect(dec.decodeState(first)).toStrictEqual([1])
    // epoch byte 1; replace (code 1, index 0), parent 0, value 5
    vector({ enc, dec }, { op: "replace", path: "/0", value: 5 }, "01 20 00 05")
    // a reset starts epoch 2; a decoder that missed it rejects the next patch
    expect(hex(enc.reset([1]))).toBe(h("f0 8002 02 b1 01"))
    const msg = enc.encode({ op: "replace", path: "/0", value: 6 })
    expect(hex(msg)).toBe(h("02 20 00 06"))
    expect(() => dec.decode(msg)).toThrow(expect.objectContaining({ code: "OUT_OF_SYNC" }))
    const fresh = new PatchDecoder()
    fresh.decodeState(enc.snapshot([6]))
    expect(fresh.decode(msg)).toStrictEqual([{ op: "replace", path: "/0", value: 6 }])
    // without sessionCheck, a patch has no epoch byte
    expect(hex(new PatchEncoder().reset([1]))).toBe("f000b101")
  })
})

describe("patch ops", () => {
  // root map 0: p (typed P, node 1), m (map, node 2), l (array, node 3); keys p 0, m 1, a 2, l 3
  const TYPES = { P: ["x", "y"] }
  const session = () => pair({ p: { x: 1, y: 2 }, m: { a: 1 }, l: [1, 2] }, { types: TYPES })

  test("the reset snapshot of the op state", () => {
    // f0, flags 81 (1 | 16 | 64), body length 15; types; body: map of 3: "p" P{1, 2}, "m" {"a": 1}, "l" [1, 2];
    // pool "p", "m", "a", "l"
    expect(hex(session().snapshot)).toBe(h("f0 51 0d 01 8150 02 8178 8179 d3 04 a0 01 02 04 d1 04 01 04 b2 01 02 706d616c"))
  })

  test("code 0: add (array insert, append, typed prop, existing map slot)", () => {
    const s = session()
    vector(s, { op: "add", path: "/l/1", value: 7 }, "01 03 07") // index 1, parent 3, 7
    vector(s, { op: "add", path: "/l/-", value: 8 }, "03 03 08", [{ op: "add", path: "/l/3", value: 8 }])
    vector(s, { op: "add", path: "/p/y", value: 3 }, "01 01 03") // prop 1 of node 1
    vector(s, { op: "add", path: "/m/a", value: 5 }, "00 02 05") // slot 0 of node 2
    // an oldValue of add is not encoded
    vector(s, { op: "add", path: "/l/0", value: 1, oldValue: 5 } as JsonPatch, "00 03 01", [{ op: "add", path: "/l/0", value: 1 }])
  })

  test("codes 1 and 2: replace and remove", () => {
    const s = session()
    vector(s, { op: "replace", path: "/l/0", value: 9 }, "20 03 09")
    vector(s, { op: "replace", path: "/m/a", value: "é" }, "20 02 81 c3a9") // inline string: 1 unit, UTF-8
    vector(s, { op: "remove", path: "/l/0" }, "40 03")
    // a typed prop: remove makes it absent; replace needs it present; add sets it again
    vector(s, { op: "remove", path: "/p/x" }, "40 01")
    expect(() => s.enc.encode({ op: "replace", path: "/p/x", value: 1 })).toThrow(expect.objectContaining({ code: "BAD_PATH" }))
    expect(() => s.dec.decode(bytes("20 01 05"))).toThrow(expect.objectContaining({ code: "OUT_OF_SYNC" }))
    vector(s, { op: "add", path: "/p/x", value: 4 }, "00 01 04")
    // a remove frees the subtree: the next node takes its id (3)
    vector(s, { op: "remove", path: "/l" }, "42 00")
    // "l" was freed with its only slot: a literal again, re-entering as entry 3; the arrays take node ids 3 and 4
    vector(s, { op: "add", path: "/l", value: [[]] }, "60 00 04 6c b1 b0")
  })

  test("code 3: a new map key, literal or a key-table reference", () => {
    const s = session()
    // code 3 (0x60), parent 2, literal of 1 byte (token 4) "b", value 5; "b" becomes entry 4
    vector(s, { op: "add", path: "/m/b", value: 5 }, "60 02 04 62 05")
    // "p" is entry 0: token 1
    vector(s, { op: "add", path: "/m/p", value: 1 }, "60 02 01 01")
    // a new key with a map value: "c" literal, map of 1 with literal "q" (entries 5 and 6)
    vector(s, { op: "add", path: "/m/c", value: { q: 1 } }, "60 02 04 63 d1 04 71 01")
    vector(s, { op: "add", path: "/m/d", value: { q: 2 } }, "60 02 04 64 d1 0d 02") // "q" is entry 6: token 13
    expect(liveKeys(keysOf(s.dec))).toBe('0:"p":2 1:"m":1 2:"a":1 3:"l":1 4:"b":1 5:"c":1 6:"q":2 7:"d":1')
  })

  test("codes 4 and 5: replace and remove with an oldValue (key-table refs are read only)", () => {
    const s = session()
    vector(s, { op: "replace", path: "/l/0", value: 9, oldValue: 1 }, "80 03 09 01")
    vector(s, { op: "remove", path: "/l/0", oldValue: 9 }, "a0 03 09")
    // oldValue map: "a" is entry 2 (token 5), "zz" a literal of 2 bytes (token 6) that does not enter the table
    vector(s, { op: "replace", path: "/m/a", value: 2, oldValue: { a: 1, zz: 2 } }, "80 02 02 d2 05 01 06 7a7a 02")
    expect(keysOf(s.enc).count).toBe(4)
    // oldValue of a typed shape: typed 0
    vector(s, { op: "replace", path: "/m/a", value: 3, oldValue: { x: 1 } }, "80 02 03 a0 01 c1")
    vector(s, { op: "remove", path: "/p/y", oldValue: 2 }, "a1 01 02")
  })

  test("SAME_PARENT", () => {
    const s = session()
    // second op: code 1 | SAME_PARENT | index 1 = 0x31, no parent id
    vector(s, [{ op: "replace", path: "/l/0", value: 9 }, { op: "replace", path: "/l/1", value: 8 }], "20 03 09 31 08")
    // a different parent between them is written again
    vector(s, [
      { op: "replace", path: "/l/0", value: 1 },
      { op: "replace", path: "/m/a", value: 3 },
      { op: "remove", path: "/l/1" },
      { op: "add", path: "/l/-", value: 4 },
    ], "20 03 01 20 02 03 41 03 11 04", [
      { op: "replace", path: "/l/0", value: 1 },
      { op: "replace", path: "/m/a", value: 3 },
      { op: "remove", path: "/l/1" },
      { op: "add", path: "/l/1", value: 4 },
    ])
    // the parent of a new key is shared too: 0x70 = code 3 | SAME_PARENT
    vector(s, [{ op: "add", path: "/m/b", value: 1 }, { op: "add", path: "/m/c", value: 2 }], "60 02 04 62 01 70 04 63 02")
  })

  test("index escape: index 15 and above", () => {
    const s = pair({ l: Array.from({ length: 20 }, (_, i) => i), m: Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["k" + i, i])) })
    // root 0, l 1, m 2
    vector(s, { op: "replace", path: "/l/14", value: 99 }, "2e 01 63") // index 14 fits the op byte
    vector(s, { op: "replace", path: "/l/15", value: 99 }, "2f 01 00 63") // 15: escaped, varint 0
    vector(s, { op: "replace", path: "/l/17", value: 99 }, "2f 01 02 63")
    vector(s, { op: "add", path: "/l/-", value: 1 }, "0f 01 05 01", [{ op: "add", path: "/l/20", value: 1 }])
    vector(s, { op: "remove", path: "/l/20" }, "4f 01 05")
    vector(s, { op: "replace", path: "/l/0", value: 1 }, "20 01 01")
    vector(s, { op: "replace", path: "/m/k18", value: 1 }, "2f 02 03 01") // slot 18
    vector(s, [{ op: "replace", path: "/l/15", value: 2 }, { op: "replace", path: "/l/16", value: 2 }], "2f 01 00 02 3f 01 02")
  })

  test("reserved op codes and values", () => {
    const s = session()
    expect(() => s.dec.decode(bytes("c0 00 01"))).toThrow(expect.objectContaining({ code: "MALFORMED" })) // code 6
    expect(() => s.dec.decode(bytes("e0 00 01"))).toThrow(expect.objectContaining({ code: "MALFORMED" })) // code 7
    expect(() => s.dec.decode(bytes("f0 00 01"))).toThrow("the message is a snapshot")
    expect(() => s.dec.decode(bytes("20 03 cf"))).toThrow(expect.objectContaining({ code: "MALFORMED" })) // 0xCF
    expect(() => decodeValue(bytes("cf"))).toThrow(expect.objectContaining({ code: "MALFORMED" }))
  })
})

describe("value tags", () => {
  const f64 = (v: number) => Buffer.from(new Float64Array([v]).buffer).toString("hex")
  const f32 = (v: number) => Buffer.from(new Float32Array([v]).buffer).toString("hex")
  const cases: Array<[string, unknown, string, unknown?]> = [
    ["int 0", 0, "00"],
    ["int 127", 127, "7f"],
    ["uint 128", 128, "c5 8001"],
    ["uint 2^53 - 1", 2 ** 53 - 1, "c5 ffffffffffffff0f"],
    ["int -1", -1, "ff"],
    ["int -32", -32, "e0"],
    ["negint -33", -33, "c6 20"],
    ["negint -2^53 + 1", -(2 ** 53) + 1, "c6 feffffffffffff0f"],
    ["-0 is 0", -0, "00", 0],
    ["float32 0.5", 0.5, `c7 ${f32(0.5)}`],
    ["float32 2^53 (an exact float32, not a varint)", 2 ** 53, "c7 0000005a"],
    ["float64 0.1", 0.1, "c8 9a9999999999b93f"],
    ["float64 NaN (not an exact float32)", NaN, `c8 ${f64(NaN)}`],
    ["float32 -Infinity", -Infinity, "c7 000080ff"],
    ["null", null, "c0"],
    ["undefined", undefined, "c1"],
    ["false", false, "c2"],
    ["true", true, "c3"],
    ["string of 0 units", "", "80"],
    ["string of 31 units", "a".repeat(31), "9f" + "61".repeat(31)],
    ["string of 32 units", "a".repeat(32), "c4 20" + "61".repeat(32)],
    ["fixstr counts UTF-16 units, writes UTF-8", "é".repeat(31), "9f" + "c3a9".repeat(31)],
    ["long string: UTF-8 byte length", "é".repeat(32), "c4 40" + "c3a9".repeat(32)],
    ["emoji: 2 units", "😀", "82 " + utf8("😀")],
    ["array of 0", [], "b0"],
    ["array of 15", new Array(15).fill(1), "bf" + "01".repeat(15)],
    ["array of 16", new Array(16).fill(1), "ca 10" + "01".repeat(16)],
    ["array keeps undefined", [undefined, 1], "b2 c1 01"],
    ["map of 0", {}, "d0"],
    ["map of 1 (literal key token 4)", { a: 1 }, "d1 0461 01"],
    ["map of 15", Object.fromEntries(Array.from({ length: 15 }, (_, i) => [String.fromCharCode(97 + i), 0])),
      "df" + Array.from({ length: 15 }, (_, i) => "04" + (97 + i).toString(16) + "00").join("")],
    ["map of 16", Object.fromEntries(Array.from({ length: 16 }, (_, i) => [String.fromCharCode(97 + i), 0])),
      "cb 10" + Array.from({ length: 16 }, (_, i) => "04" + (97 + i).toString(16) + "00").join("")],
    ["map key of 2-byte UTF-8 (token (2 + 1) * 2 = 6)", { é: 1 }, "d1 06c3a9 01"],
    ["Date", new Date(0), "cc 0000000000000000"],
    ["invalid Date", new Date(NaN), `cc ${f64(NaN)}`],
    ["binary", new Uint8Array([1, 2, 3]), "cd 03 010203"],
    ["binary of 0", new Uint8Array(0), "cd 00"],
  ]
  test.each(cases)("%s", (_, value, expected, decoded) => {
    expect(hex(encodeValue(value))).toBe(h(expected))
    expect(decodeValue(bytes(expected))).toStrictEqual(decoded ?? value)
  })

  test("typed objects: type 0..15 in the tag, 16 and above after 0xC9; absent props are 0xC1", () => {
    const types = Object.fromEntries(Array.from({ length: 18 }, (_, i) => ["T" + i, ["p" + i, "q"]]))
    const options = { types }
    expect(hex(encodeValue({ p0: 1 }, options))).toBe("a001c1")
    expect(hex(encodeValue({ p15: 1, q: 2 }, options))).toBe("af0102")
    expect(hex(encodeValue({ p16: 1 }, options))).toBe("c91001c1")
    expect(hex(encodeValue({ p17: [] }, options))).toBe("c911b0c1")
    expect(decodeValue(bytes("c91001c1"), options)).toStrictEqual({ p16: 1 })
    expect(decodeValue(bytes("af0102"), options)).toStrictEqual({ p15: 1, q: 2 })
  })

  test("declared strings: 0xCE and the index; a map value 0xC1 is not assigned", () => {
    const options = { strings: ["on", "off"] }
    expect(hex(encodeValue(["off", "on", "of"], options))).toBe(h("b3 ce01 ce00 82 6f66"))
    expect(decodeValue(bytes("b3 ce01 ce00 82 6f66"), options)).toStrictEqual(["off", "on", "of"])
    expect(() => decodeValue(bytes("ce02"), options)).toThrow(expect.objectContaining({ code: "OUT_OF_SYNC" }))
    expect(hex(encodeValue({ a: undefined, b: 1 }))).toBe(h("d2 0461 c1 0462 01"))
    expect(decodeValue(bytes("d2 0461 c1 0462 01"))).toStrictEqual({ b: 1 })
  })

  test("containers in node mode at the 15/16 boundaries (patch values)", () => {
    const s = pair({ l: [] })
    vector(s, { op: "add", path: "/l/0", value: new Array(15).fill(0) }, "00 01 bf" + "00".repeat(15))
    vector(s, { op: "add", path: "/l/0", value: new Array(16).fill(0) }, "00 01 ca10" + "00".repeat(16))
    const m16 = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [String.fromCharCode(97 + i), i]))
    const byte = (v: number) => v.toString(16).padStart(2, "0")
    // "l" (key 11) is entry 0 already: token 1; a..k enter as entries 1..11, m..p as 12..15
    const entry = (i: number) => i < 11 ? i + 1 : i === 11 ? 0 : i
    vector(s, { op: "add", path: "/l/0", value: m16 }, "00 01 cb10" + Array.from({ length: 16 }, (_, i) => (i === 11 ? "01" : "04" + byte(97 + i)) + byte(i)).join(""))
    // the same keys again: references, token 2 * entry + 1
    vector(s, { op: "add", path: "/l/0", value: m16 }, "00 01 cb10" + Array.from({ length: 16 }, (_, i) => byte(2 * entry(i) + 1) + byte(i)).join(""))
  })
})

describe("key table: keys of at most 64 UTF-16 units enter", () => {
  test.each([
    ["64 ASCII units", "k".repeat(64), true],
    ["65 ASCII units", "k".repeat(65), false],
    ["64 units of 2-byte UTF-8", "é".repeat(64), true],
    ["32 emoji = 64 units", "😀".repeat(32), true],
    ["32 emoji and 1 unit = 65 units", "😀".repeat(32) + "a", false],
  ])("%s", (_, key, enters) => {
    // root map 0: m (node 1), n (node 2); entries m 0, n 1
    const s = pair({ m: {}, n: {} })
    const literal = varint((Buffer.byteLength(key) + 1) * 2) + utf8(key)
    vector(s, { op: "add", path: "/m/" + key, value: 1 }, "60 01 " + literal + " 01")
    // the second use is a reference to entry 2 (token 5) when the key entered, else a literal again
    vector(s, { op: "add", path: "/n/" + key, value: 1 }, "60 02 " + (enters ? "05" : literal) + " 01")
    // in a reset snapshot too: pooled literal (token (units + 1) * 2) entering as entry 1 (after "m"), then a
    // reference (token 3) or the literal again
    const snap = pair({ m: { [key]: 1 }, n: { [key]: 2 } })
    const units = varint((key.length + 1) * 2)
    const body = h(`d2 04 d1 ${units} 01 04 d1 ${enters ? "03" : units} 02`)
    expect(hex(snap.snapshot)).toBe(h(`f0 50 ${varint(body.length / 2)} ${body} 6d ${utf8(key)} 6e ${enters ? "" : utf8(key)}`))
    compareSchema(snap.enc, snap.dec, "snapshot")
  })
})

describe("readme example", () => {
  const state = {
    clients: {
      "1": { name: "Foo" },
      "2": { name: "Baz", info: "FooBaz" },
    },
    objects: [
      { id: 1, name: "Foo" },
      { id: 2, name: "Foo", foo: "Baz" },
    ],
    foo: { baz: false },
  }
  const types = {
    State: ["clients", "objects", "foo"],
    Client: ["name", "info"],
    Object: ["id", "name", "foo"],
    Foo: ["baz"],
  }

  test("sizes and bytes", () => {
    const encoder = new PatchEncoder({ types })
    const snapshot = encoder.reset(state)
    // readme: 122 155. f0, flags 81 (1 | 16 | 64), body length 21; 4 types; body: State{ map of 2: "1" Client{"Foo",
    // absent}, "2" Client{"Baz", "FooBaz"}; array of 2: Object{1, "Foo", absent}, Object{2, "Foo", "Baz"};
    // Foo{false} }; pool of the 8 body strings
    expect([snapshot.length, JSON.stringify(state).length]).toStrictEqual([122, 155])
    expect(hex(snapshot)).toBe(h("f0 51 15 04"
      + ` 85${utf8("State")} 03 87${utf8("clients")} 87${utf8("objects")} 83${utf8("foo")}`
      + ` 86${utf8("Client")} 02 84${utf8("name")} 84${utf8("info")}`
      + ` 86${utf8("Object")} 03 82${utf8("id")} 84${utf8("name")} 83${utf8("foo")}`
      + ` 83${utf8("Foo")} 01 83${utf8("baz")}`
      + " a0 d2 04 a1 83 c1 04 a1 83 86 b2 a2 01 83 c1 a2 02 83 83 a3 c2"
      + ` ${utf8("1Foo2BazFooBazFooFooBaz")}`))

    // the snapshot is 58 bytes (as in the readme): f0, flags 148 (4 | 16 | 128), body length 21, fingerprint;
    // key table: K = 2, R = 1, (0, 2), "1", "2"; body with key references (tokens 1 and 3); pool
    const late = encoder.snapshot(state, { types: false })
    expect(late.length).toBe(58)
    expect(hex(late.subarray(0, 4))).toBe("f0940115")
    expect(hex(late.subarray(8, 37))).toBe(h("02 01 00 02 8131 8132 a0 d2 01 a1 83 c1 03 a1 83 86 b2 a2 01 83 c1 a2 02 83 83 a3 c2"))

    const patch1 = { op: "add", path: "/clients/3", value: { name: "FooBaz", info: "test" } } as const
    const message1 = encoder.encode(patch1)
    // 17 72: code 3, parent 1 (clients), literal "3", Client{"FooBaz", "test"}
    expect([message1.length, JSON.stringify(patch1).length]).toStrictEqual([17, 72])
    expect(hex(message1)).toBe(h(`60 01 04 33 a1 86${utf8("FooBaz")} 84${utf8("test")}`))

    const patch2 = { op: "replace", path: "/foo/baz", value: true } as const
    const message2 = encoder.encode(patch2)
    // 3 47: replace prop 0 of node 7 (foo), true
    expect([message2.length, JSON.stringify(patch2).length]).toStrictEqual([3, 47])
    expect(hex(message2)).toBe("2007c3")

    const message3 = encoder.encode([
      { op: "replace", path: "/objects/0/name", value: "Bar" },
      { op: "remove", path: "/clients/1" },
    ])
    // 8: replace prop 1 of node 5, "Bar"; remove slot 0 of node 1
    expect(message3.length).toBe(8)
    expect(hex(message3)).toBe(h(`21 05 83${utf8("Bar")} 40 01`))

    const decoder = new PatchDecoder()
    expect(decoder.decodeState(snapshot)).toStrictEqual(state)
    expect(decoder.decode(message1)).toStrictEqual([{ op: "add", path: "/clients/3", value: { name: "FooBaz", info: "test" } }])
    expect(decoder.decode(message2)).toStrictEqual([{ op: "replace", path: "/foo/baz", value: true }])
    expect(decoder.decode(message3)).toStrictEqual([{ op: "replace", path: "/objects/0/name", value: "Bar" }, { op: "remove", path: "/clients/1" }])
    compareSchema(encoder, decoder, "readme")

    const typedClient = new PatchDecoder({ types })
    expect(typedClient.decodeState(late)).toStrictEqual(state)

    // the sizes the readme's example prints are these
    const readme = readFileSync(new URL("../readme.md", import.meta.url), "utf8")
    for (const [logged, printed] of [
      ["snapshot.length, JSON.stringify(state).length", `${snapshot.length} ${JSON.stringify(state).length}`],
      ["encoder.snapshot(state, { types: false }).length", `${late.length}`],
      ["message1.length, JSON.stringify(patch1).length", `${message1.length} ${JSON.stringify(patch1).length}`],
      ["message2.length, JSON.stringify(patch2).length", `${message2.length} ${JSON.stringify(patch2).length}`],
      ["message3.length", `${message3.length}`],
    ]) {
      expect(readme).toContain(`console.log(${logged})\n// ${printed}\n`)
    }
  })
})

describe("the documents name the limits of the code", () => {
  test("README, SPEC and CHANGELOG numbers are the constants", () => {
    const readme = readFileSync(new URL("../readme.md", import.meta.url), "utf8")
    const spec = readFileSync(new URL("../SPEC.md", import.meta.url), "utf8")
    const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8")
    /** 1024 as "1 024", as the documents write numbers */
    const n = (v: number): string => String(v).replace(/\B(?=(\d{3})+$)/g, " ")
    for (const text of [
      `more than ${MAX_COMPILED_PROPS} props stay interpreted`,
      `whose props are longer than ${n(MAX_COMPILED_PEER_JSON)} characters as JSON`,
      `generate at most ${MAX_CACHED_PER_PEER_TABLE} functions and all snapshots of the process together ${MAX_CACHED_FOR_PEERS}`,
      `the declared types of a codec ${MAX_CACHED_PER_TABLE}, the process at most ${n(MAX_CACHED)}`,
      `| \`maxKeys\` | \`${DEFAULT_MAX_KEYS}\` |`,
      `| \`maxArrayLength\` | \`2 ** ${Math.log2(DEFAULT_MAX_ARRAY_LENGTH)}\` |`,
      `nest at most ${MAX_DEPTH} levels deep`,
      `shared ${CHUNK / 1024} KB buffers`,
    ]) {
      expect(readme).toContain(text)
    }
    for (const text of [
      `at most ${MAX_DEPTH} levels deep`,
      `default ${DEFAULT_MAX_KEYS}`,
      `at most ${MAX_CACHED_FOR_PEERS} functions, for types of at most ${MAX_COMPILED_PROPS} props that are at most ${n(MAX_COMPILED_PEER_JSON)} characters long as JSON`,
      `with ${MAX_CACHED_FOR_PEERS} functions of ${MAX_COMPILED_PROPS} props`,
    ]) {
      expect(spec).toContain(text)
    }
    for (const text of [
      `${MAX_CACHED_FOR_PEERS} functions for all snapshots together`,
      `none for a type whose props are longer than ${n(MAX_COMPILED_PEER_JSON)} characters as JSON`,
      `nest at most ${MAX_DEPTH} levels deep`,
    ]) {
      expect(changelog).toContain(text)
    }
    // the bound on what peers' code keeps is the same number in both
    expect(spec).toContain("at most about 22 MB")
    expect(changelog).toContain("at most about 22 MB")
  })

  test("the README pins the CDN script to this version; the CHANGELOG's performance numbers are the benchmark's", () => {
    const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8")
    const readme = read("../readme.md")
    const changelog = read("../CHANGELOG.md")
    const results = read("../bench/RESULTS.md")
    const { version } = JSON.parse(read("../package.json")) as { version: string }
    expect(readme).toContain(`https://cdn.jsdelivr.net/npm/patchpack@${version}/browser/patchpack.min.js`)
    expect([...readme.matchAll(/patchpack@(\d[\w.-]*)/g)].map((m) => m[1])).toStrictEqual([version])

    // the cells of the first table that has the case (patchpack vs colyseus): colyseus, 0.4.2, ratio, current, ratio, then bytes of the three
    const cells = (id: string): string[] => {
      const row = results.split("\n").find((l) => l.startsWith(`| ${id} | `))
      expect(row, id).toBeDefined()
      return row!.split("|").slice(2, -1).map((c) => c.trim())
    }
    const scale: Record<string, number> = { ns: 1e-3, "µs": 1, ms: 1e3 }
    /** a time in µs and how many decimals it was written with, in its unit */
    const time = (text: string): { us: number, unit: string, decimals: number } => {
      const m = /^([\d.]+) (ns|µs|ms)/.exec(text)
      expect(m, text).not.toBeNull()
      return { us: Number(m![1]) * scale[m![2]!]!, unit: m![2]!, decimals: m![1]!.split(".")[1]?.length ?? 0 }
    }
    /** the changelog's number is the benchmark's, rounded as the changelog writes it */
    const same = (written: string, measured: number, unit: number, decimals: number): void => {
      expect(Number(written), `${written} for ${measured}`).toBe(Number((measured / unit).toFixed(decimals)))
    }
    const rows: Array<[string, string]> = [
      ["snapshot encode, 50 users / 1 000 messages", "state/small/encode"],
      ["snapshot decode, 50 users / 1 000 messages", "state/small/decode"],
      ["snapshot encode, 100 users / 10 000 messages", "state/large/encode"],
      ["snapshot decode, 100 users / 10 000 messages", "state/large/decode"],
      ["primitive patch encode", "stream/primitive/encode"],
      ["primitive patch decode", "stream/primitive/decode"],
      ["message push encode, state of 10 000 users and messages", "scale/push/10000/encode"],
      ["message push decode, state of 10 000 users and messages", "scale/push/10000/decode"],
    ]
    const table = (label: string): string[] => {
      const row = changelog.split("\n").find((l) => l.startsWith(`| ${label} | `))
      expect(row, label).toBeDefined()
      return row!.split("|").slice(2, -1).map((c) => c.trim())
    }
    for (const [label, id] of rows) {
      const [base, current] = table(label)
      const c = cells(id)
      for (const [written, measured] of [[base!, c[1]!], [current!, c[3]!]] as const) {
        const w = time(written)
        same(written.split(" ")[0]!, time(measured).us, scale[w.unit]!, w.decimals)
      }
    }
    const bytes = (text: string): number => Number(text.replace(/[ ,]/g, "").replace("bytes", ""))
    const [sizeBase, sizeCurrent] = table("snapshot size, 50 users / 1 000 messages")
    expect([bytes(sizeBase!), bytes(sizeCurrent!)]).toStrictEqual([bytes(cells("state/small/encode")[6]!), bytes(cells("state/small/encode")[7]!)])
    const [patchBase, patchCurrent] = table("average primitive patch size")
    expect([bytes(patchBase!), bytes(patchCurrent!)]).toStrictEqual([bytes(cells("stream/primitive/encode")[6]!), bytes(cells("stream/primitive/encode")[7]!)])

    // the bimodal cell: the rounds the changelog names are the ones the benchmark notes give
    const rounds = /\(rounds ([\d.]+), ([\d.]+) and ([\d.]+) µs: median ([\d.]+) µs\)/.exec(results)
    expect(rounds).not.toBeNull()
    const r = rounds!.slice(1, 4).map(Number)
    expect(changelog).toContain(`${table("snapshot decode, 100 users / 10 000 messages")[1]!.split(" ")[0]} µs (rounds ${Math.min(...r)}–${Math.max(...r)}`)
    same(rounds![4]!, time(cells("state/large/decode")[3]!).us, 1, 0)

    // the highlights' factors and percentages, from the same cells
    const ratio = (id: string): number => time(cells(id)[1]!).us / time(cells(id)[3]!).us
    const factor = (re: RegExp, measured: number): void => {
      const m = re.exec(changelog)
      expect(m, String(re)).not.toBeNull()
      same(m![1]!, measured, 1, m![1]!.split(".")[1]?.length ?? 0)
    }
    factor(/a snapshot encodes about ([\d.]+)× faster/, ratio("state/small/encode"))
    factor(/and decodes about ([\d.]+)× faster, a primitive patch/, ratio("state/small/decode"))
    factor(/a primitive patch encodes about ([\d.]+)×/, ratio("stream/primitive/encode"))
    factor(/× and decodes about ([\d.]+)× faster; snapshots/, ratio("stream/primitive/decode"))
    const smaller = (id: string): number => 100 * (1 - bytes(cells(id)[7]!) / bytes(cells(id)[6]!))
    factor(/snapshots are about ([\d.]+)% and patches/, smaller("state/small/encode"))
    factor(/and patches about ([\d.]+)% smaller/, smaller("stream/primitive/encode"))

    // the states the changelog names are the benchmark's
    const chat = (size: string): string => {
      const m = new RegExp(`^### ${size}: chat, (\\d+) users / ([\\d ]+) messages$`, "m").exec(results)
      expect(m, size).not.toBeNull()
      return `${m![1]} users / ${m![2]} messages`
    }
    const small = chat("small")
    const large = chat("large")
    expect(rows.map(([label]) => label).filter((label) => label.startsWith("snapshot "))).toStrictEqual([
      `snapshot encode, ${small}`, `snapshot decode, ${small}`, `snapshot encode, ${large}`, `snapshot decode, ${large}`,
    ])
    expect(changelog).toContain(`on a typed chat state (${small.replace(" / ", ", ")}):`)
    expect(changelog).toContain(`| snapshot size, ${small} |`)

    // the hand-written notes: the profiled cells' times, the size differences with colyseus, the bundle's mean
    for (const id of ["state/small/encode", "state/small/decode", "stream/primitive/encode", "stream/primitive/decode"]) {
      const m = new RegExp(`^\\| \`${id}\` \\| ([\\d.]+ (?:ns|µs|ms))`, "m").exec(results)
      expect(m, id).not.toBeNull()
      const w = time(m![1]!)
      same(m![1]!.split(" ")[0]!, time(cells(id)[3]!).us, scale[w.unit]!, w.decimals)
    }
    const sizes = /The typed chat states are ([\d.]+)% \(tiny\), ([\d.]+)% \(small\) and ([\d.]+)% \(large\) smaller than colyseus, the deep org tree ([\d.]+)%/.exec(results)
    expect(sizes).not.toBeNull()
    const lessThanColyseus = (id: string): number => 100 * (1 - bytes(cells(id)[7]!) / bytes(cells(id)[5]!))
    ;["tiny", "small", "large", "deep"].forEach((size, i) => {
      same(sizes![i + 1]!, lessThanColyseus(`state/${size}/encode`), 1, sizes![i + 1]!.split(".")[1]?.length ?? 0)
    })
    const mean = /Geometric mean browser ÷ current: ([\d.]+)×/.exec(results)
    expect(mean).not.toBeNull()
    expect(results).toContain(`(geometric mean ${mean![1]}× in the table above)`)

    // the hand-written note on the scale cells' spread: the ± of the tables (half the range of the rounds), per row
    const spreads = (sections: readonly string[]): Array<[string, number]> => results.split(/^## /m)
      .filter((s) => sections.some((title) => s.startsWith(title)))
      .flatMap((s) => s.split("\n").filter((l) => l.startsWith("| ")).flatMap((l) => {
        const row = l.split("|").slice(1, -1).map((c) => c.trim())
        return row.flatMap((c) => /±([\d.]+)%/.exec(c)?.[1] ?? []).map((x): [string, number] => [row[0]!, Number(x)])
      }))
    /** nearest-rank percentile */
    const pct = (xs: readonly number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.ceil(p * xs.length) - 1]!
    const scaleSpreads = spreads(["Patch latency as the state grows"])
    const others = spreads(["Full state snapshot", "Patch stream", "Schema construction"]).map(([, x]) => x)
    const byRow = new Map<string, number[]>()
    for (const [row, x] of scaleSpreads) { byRow.set(row, [...byRow.get(row) ?? [], x]) }
    const perRow = (f: (xs: number[]) => number): string => {
      const xs = [...byRow.values()].map(f)
      return `±${Math.min(...xs).toFixed(1)}-${Math.max(...xs).toFixed(1)}%`
    }
    const all = scaleSpreads.map(([, x]) => x)
    const max = Math.max(...all)
    const top = scaleSpreads.find(([, x]) => x === max)![0]
    const rowMax = (row: string): string => `\`${row}\` ±${Math.max(...byRow.get(row)!).toFixed(1)}%`
    expect(results).toContain(`half the range of the rounds (the \`±\` of the tables) was ${perRow((xs) => pct(xs, 0.5))} for the median scale cell of each implementation (±${pct(all, 0.5).toFixed(1)}% over all of them), ${perRow((xs) => pct(xs, 0.9))} at the 90th percentile (±${pct(all, 0.9).toFixed(1)}% over all) and at most ±${max.toFixed(1)}% (\`${top}\`; ${rowMax("patchpack [current]")}, ${rowMax("patchpack-untyped [current]")}), against ±${pct(others, 0.5).toFixed(1)}% and ±${pct(others, 0.9).toFixed(1)}% for the other cells (full state, patch stream and schema construction; percentiles by nearest rank)`)

    // the hand-written note on remove-mid names colyseus's range from the table
    const coly = ["encode", "decode"].map((d) => time(cells(`scale/remove-mid/10000/${d}`)[0]!).us)
    expect(results).toContain(`O(n) by design (colyseus ${Math.round(Math.min(...coly))}–${Math.round(Math.max(...coly))} µs)`)
  })
})
