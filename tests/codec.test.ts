import { describe, test, expect } from "vite-plus/test"
import fc from "fast-check"

import { encodeValue, decodeValue, PatchEncoder, PatchDecoder } from "../src/index"
import { Writer, varintSize } from "../src/codec/writer"
import { byteOrder, isLittleEndian } from "../src/codec/float"
import { Reader } from "../src/codec/reader"
import { utf8Length, asciiRead } from "../src/codec/utf8"
import { codegenAvailable, setFunctionFactory } from "../src/codegen"
import { bytes, hex, fcParams } from "./helpers"

const enc = (v: unknown) => hex(encodeValue(v))

describe.each([true, false])("codegen: %s", (codegen) => {
  describe("value tags: exact bytes", () => {
    test("integers", () => {
      expect(enc(0)).toBe("00")
      expect(enc(-0)).toBe("00")
      expect(enc(127)).toBe("7f")
      expect(enc(128)).toBe("c58001")
      expect(enc(-1)).toBe("ff")
      expect(enc(-32)).toBe("e0")
      expect(enc(-33)).toBe("c620")
      expect(enc(2 ** 31 - 1)).toBe("c5ffffffff07")
      expect(enc(-(2 ** 31))).toBe("c7000000cf")
      expect(enc(2 ** 31)).toBe("c70000004f")
      expect(enc(2 ** 32)).toBe("c70000804f")
      expect(enc(1_700_000_000_000)).toBe("c580d095ffbc31")
      expect(enc(2 ** 53 - 1)).toBe("c5ffffffffffffff0f")
      expect(enc(-(2 ** 53) + 1)).toBe("c6feffffffffffff0f")
      expect(enc(-(2 ** 40))).toBe("c7000080d3")
      for (const v of [0, 127, 128, -32, -33, 2 ** 31, 2 ** 32, 1_700_000_000_000, 2 ** 53 - 1, -(2 ** 53) + 1, -(2 ** 40)]) {
        expect(decodeValue(encodeValue(v))).toBe(v)
      }
    })

    test("exact float32 wins only when its integer encoding would be longer", () => {
      expect(enc(2 ** 28 - 16)).toBe("c5f0ffff7f")
      expect(enc(2 ** 28)).toBe("c70000804d")
      expect(enc(2 ** 28 + 1)).toBe("c58180808001")
      expect(enc(-(2 ** 28))).toBe("c6ffffff7f")
      expect(enc(-(2 ** 28) - 32)).toBe("c7010080cd")
      expect(decodeValue(bytes("c58080808001"))).toBe(2 ** 28)
    })

    test("floats: float32 only when exact", () => {
      expect(enc(1.5)).toBe("c70000c03f")
      expect(enc(0.1)).toBe("c89a9999999999b93f")
      expect(enc(NaN)).toBe("c8000000000000f87f")
      expect(enc(Infinity)).toBe("c70000807f")
      expect(enc(-Infinity)).toBe("c7000080ff")
      expect(enc(2 ** 53)).toBe("c70000005a")
      expect(enc(2 ** 60 + 2 ** 20)).toBe("c8001000000000b043")
      for (const v of [1.5, 0.1, Infinity, -Infinity, 2 ** 53, 2 ** 60 + 2 ** 20, -1e-300, 3.4028234663852886e38]) {
        expect(decodeValue(encodeValue(v))).toBe(v)
      }
      expect(decodeValue(encodeValue(NaN))).toBeNaN()
    })

    test("constants, Date, binary", () => {
      expect(enc(null)).toBe("c0")
      expect(enc(undefined)).toBe("c1")
      expect(enc(false)).toBe("c2")
      expect(enc(true)).toBe("c3")
      expect(enc(new Date(1000))).toBe("cc0000000000408f40")
      expect(enc(new Date(NaN))).toBe("cc000000000000f87f")
      expect(enc(new Uint8Array([1, 2]))).toBe("cd020102")
      expect(enc(new Uint16Array([0x0201]).buffer)).toBe("cd020102")
      const d = decodeValue<Uint8Array>(bytes("cd020102"))
      expect(d).toStrictEqual(new Uint8Array([1, 2]))
    })

    test("strings: fixstr up to 31 units, then 0xC4 with the byte length", () => {
      expect(enc("")).toBe("80")
      expect(enc("a")).toBe("8161")
      expect(enc("a".repeat(31))).toBe("9f" + "61".repeat(31))
      expect(enc("a".repeat(32))).toBe("c420" + "61".repeat(32))
      // reserved 2-byte length (3 × 43 > 127) shifted back to 1 byte
      expect(enc("a".repeat(43))).toBe("c42b" + "61".repeat(43))
      expect(enc("é".repeat(43))).toBe("c456" + "c3a9".repeat(43))
      // above 64 units: TextEncoder.encodeInto
      expect(enc("b".repeat(100))).toBe("c464" + "62".repeat(100))
      expect(enc("€".repeat(100))).toBe("c4ac02" + "e282ac".repeat(100))
      for (const s of ["", "a", "a".repeat(31), "a".repeat(32), "é".repeat(43), "b".repeat(100), "€".repeat(100), "x".repeat(70000)]) {
        expect(decodeValue(encodeValue(s))).toBe(s)
      }
    })

    test("multi-byte characters and surrogates", () => {
      expect(enc("é")).toBe("81c3a9")
      expect(enc("€")).toBe("81e282ac")
      expect(enc("😀")).toBe("82f09f9880")
      expect(enc("a😀")).toBe("8361f09f9880")
      // lone surrogates become U+FFFD and keep their UTF-16 length
      expect(enc("\ud800")).toBe("81efbfbd")
      expect(enc("\udc00")).toBe("81efbfbd")
      expect(enc("\ud800a")).toBe("82efbfbd61")
      expect(enc("a\ud800")).toBe("82" + "61efbfbd")
      for (const s of ["é", "€", "😀", "aé€😀", "ü".repeat(40), "😀".repeat(20), "😀".repeat(40)]) {
        expect(decodeValue(encodeValue(s))).toBe(s)
      }
      expect(decodeValue(encodeValue("\ud800x\udc00".repeat(30)))).toBe("�x�".repeat(30))
    })

    test("containers at the 15/16 boundaries", () => {
      expect(enc([])).toBe("b0")
      expect(enc(new Array(15).fill(0))).toBe("bf" + "00".repeat(15))
      expect(enc(new Array(16).fill(0))).toBe("ca10" + "00".repeat(16))
      expect(enc({})).toBe("d0")
      expect(enc({ a: 1 })).toBe("d1046101")
      const m15 = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [String.fromCharCode(97 + i), 0]))
      const m16 = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [String.fromCharCode(97 + i), 0]))
      expect(enc(m15).slice(0, 2)).toBe("df")
      expect(enc(m16).slice(0, 4)).toBe("cb10")
      expect(decodeValue(encodeValue(m16))).toStrictEqual(m16)
      const types = Object.fromEntries(Array.from({ length: 17 }, (_, i) => ["T" + i, ["p" + i]]))
      expect(hex(encodeValue({ p0: 1 }, { types }))).toBe("a001")
      expect(hex(encodeValue({ p15: 1 }, { types }))).toBe("af01")
      expect(hex(encodeValue({ p16: 1 }, { types }))).toBe("c91001")
      expect(decodeValue(encodeValue([{ p16: 1 }, { p3: [] }], { types }), { types })).toStrictEqual([{ p16: 1 }, { p3: [] }])
      // an absent typed prop is 0xC1
      expect(hex(encodeValue({ b: 1 }, { types: { T: ["a", "b"] } }))).toBe("a0c101")
    })

    test("declared strings", () => {
      expect(hex(encodeValue("away", { strings: ["online", "away"] }))).toBe("ce01")
      expect(hex(encodeValue("awa", { strings: ["online", "away"] }))).toBe("83617761")
    })
  })

  describe("oracle: JSON values round trip", () => {
    test("decodeValue(encodeValue(v)) equals v", () => {
      fc.assert(fc.property(fc.jsonValue(), (v) => {
        // -0 becomes 0, as in JSON
        expect(decodeValue(encodeValue(v))).toStrictEqual(JSON.parse(JSON.stringify(v)))
      }), fcParams(1000))
    })

    test("strings round trip as their well-formed form, in every string path", () => {
      fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 80 }), (s) => {
        const wellFormed = (s as any).toWellFormed()
        expect(decodeValue(encodeValue(s))).toBe(wellFormed)
        expect(decodeValue(encodeValue({ [s]: s }))).toStrictEqual({ [wellFormed]: wellFormed })
        // pooled snapshot strings
        expect(new PatchDecoder({ codegen }).decodeState(new PatchEncoder({ codegen }).reset({ [s]: [s] }))).toStrictEqual({ [wellFormed]: [wellFormed] })
        expect(utf8Length(s)).toBe(Buffer.byteLength(wellFormed))
      }), fcParams(1000))
    })

    test("leading U+FEFF is data, not a byte-order mark", () => {
      expect(new PatchDecoder({ codegen }).decodeState(new PatchEncoder({ codegen }).reset(["﻿a", "﻿"]))).toStrictEqual(["﻿a", "﻿"])
      expect(decodeValue(encodeValue("﻿".repeat(70)))).toBe("﻿".repeat(70))
    })
  })

  describe("malformed input", () => {
    const bad = (h: string) => expect(() => decodeValue(bytes(h))).toThrow("Cannot decode value: malformed message")
    test("truncated and invalid values", () => {
      bad("")
      bad("c5")
      bad("c580")
      bad("c5808080808080808001")
      bad("82")
      bad("8261")
      bad("82e282ac")
      bad("c405")
      bad("c402c3")
      bad("c7000000")
      bad("c80000")
      bad("cd05")
      bad("b2")
      bad("ca05")
      bad("d201")
      bad("cb05")
      bad("cf")
      bad("d100")
      // varints are canonical and below 2^53
      bad("c58000")
      bad("c5ff80808080808000")
      bad("c5ffffffffffffff10")
      expect(decodeValue(bytes("c5ffffffffffffff0f"))).toBe(2 ** 53 - 1)
      expect(decodeValue(bytes("c58001"))).toBe(128)
      // a key-table reference: values are self-contained, their keys are literals
      expect(() => decodeValue(bytes("d10101"))).toThrow("Cannot decode value: malformed message (at byte 2)")
      expect(() => decodeValue(bytes("0101"))).toThrow("Cannot decode value: 1 trailing byte")
      expect(() => decodeValue(bytes("a000"))).toThrow("Cannot decode value: unknown type 0")
      expect(() => decodeValue(bytes("ce00"))).toThrow("Cannot decode value: unknown declared string 0")
    })

    test("non-ASCII byte strings decode by bytes", () => {
      expect(decodeValue(bytes("c403c3a961"))).toBe("éa")
      // invalid or truncated UTF-8 decodes exactly as TextDecoder decodes it (one U+FFFD per maximal subpart)
      expect(decodeValue(bytes("c402e282"))).toBe("\ufffd")
      expect(decodeValue(bytes("81e2"))).toBe("\ufffd")
    })
  })

  describe("writer and reader internals", () => {
    test("byte order permutation and platform detection", () => {
      expect(byteOrder(true, 4)).toStrictEqual([0, 1, 2, 3])
      expect(byteOrder(false, 4)).toStrictEqual([3, 2, 1, 0])
      expect(isLittleEndian()).toBe(new Uint8Array(new Uint16Array([1]).buffer)[0] === 1)
    })

    test("varint sizes", () => {
      for (const v of [0, 127, 128, 2 ** 14, 2 ** 21, 2 ** 28, 2 ** 35, 2 ** 42, 2 ** 49, 2 ** 53 - 1]) {
        const w = new Writer(16)
        w.varint(v)
        expect(w.pos).toBe(varintSize(v))
        const r = new Reader()
        r.init(w.buf, 0, w.pos)
        expect(r.varint()).toBe(v)
      }
    })

    test("pooled chunks: messages stay valid after the chunk is replaced", () => {
      const w = new Writer(16)
      w.u8(1)
      const a = w.finish()
      w.bytes(new Uint8Array(40))
      const b = w.finish()
      w.u8(2)
      w.rewind()
      w.u8(3)
      expect(a).toStrictEqual(new Uint8Array([1]))
      expect(b.length).toBe(40)
      expect(w.finish()).toStrictEqual(new Uint8Array([3]))
    })

    test("ascii strings of every length", () => {
      const b = new Uint8Array(Array.from({ length: 20 }, (_, i) => 97 + i))
      for (let n = 0; n < 20; n++) {
        expect(asciiRead(b, 0, n)).toBe("abcdefghijklmnopqrst".slice(0, n))
      }
    })

    test("codegen probe: \"auto\" falls back when new Function is blocked", () => {
      expect(codegenAvailable()).toBe(true)
      expect(codegenAvailable()).toBe(true)
      expect((new PatchEncoder({ codegen: "auto" }) as any).codegen).toBe(true)
      expect((new PatchDecoder({ codegen: "auto" }) as any).codegen).toBe(true)
      expect((new PatchDecoder({}) as any).codegen).toBe(true)
      expect((new PatchDecoder({ codegen: false }) as any).codegen).toBe(false)
      try {
        setFunctionFactory(() => { throw new EvalError("blocked") })
        expect(codegenAvailable()).toBe(false)
        expect((new PatchEncoder({ codegen: "auto" }) as any).codegen).toBe(false)
        expect((new PatchDecoder() as any).codegen).toBe(false)
      } finally {
        setFunctionFactory(undefined)
      }
      expect(codegenAvailable()).toBe(true)
    })
  })

  describe("edge paths", () => {
    test("utf8Length of lone and paired surrogates", () => {
      expect(utf8Length("\ud800a")).toBe(4)
      expect(utf8Length("😀")).toBe(4)
      expect(utf8Length("\udc00")).toBe(3)
      expect(utf8Length("\ud800")).toBe(3)
      expect(utf8Length("éa")).toBe(3)
    })

    test("toJSON in untyped detached values", () => {
      expect(decodeValue(encodeValue({ a: { toJSON: () => [1] } }))).toStrictEqual({ a: [1] })
    })

    test("long type and prop names", () => {
      const long = "p".repeat(40)
      const enc = new PatchEncoder({ codegen, types: { ["T".repeat(40)]: [long] } })
      const dec = new PatchDecoder({ codegen })
      expect(dec.decodeState(enc.reset({ [long]: 1 }))).toStrictEqual({ [long]: 1 })
    })

    test("classes without props, with codegen", () => {
      class Empty {}
      for (const codegen of [true, false]) {
        const enc = new PatchEncoder({ codegen, types: { Empty } })
        const dec = new PatchDecoder({ codegen })
        expect(dec.decodeState(enc.reset({ e: new Empty() }))).toStrictEqual({ e: {} })
      }
    })

    test("freeing a wide subtree", () => {
      const enc = new PatchEncoder({ codegen })
      const dec = new PatchDecoder({ codegen })
      dec.decodeState(enc.reset({ a: Array.from({ length: 200 }, () => ({ x: [1] })) }))
      expect(dec.decode(enc.encode({ op: "remove", path: "/a" }))).toStrictEqual([{ op: "remove", path: "/a" }])
      expect(dec.stats).toStrictEqual(enc.stats)
      expect(enc.stats.nodes).toBe(1)
    })

    test("malformed patch op codes and snapshots", () => {
      const enc = new PatchEncoder({ codegen })
      const dec = new PatchDecoder({ codegen })
      dec.decodeState(enc.reset({ a: { b: 1 } }))
      for (const b of [0xc0, 0xd0, 0xe0, 0xff]) {
        expect(() => dec.decode(new Uint8Array([b, 0]))).toThrow("Cannot decode patch: malformed message (at byte 1)")
        dec.decodeState(enc.snapshot({ a: { b: 1 } }))
        expect(() => new PatchDecoder({ codegen }).decode(new Uint8Array([b, 0]))).toThrow("no session")
      }
      const snap = enc.snapshot({ a: { b: "xyz" } })
      // a pool shorter than the strings in the body
      expect(() => new PatchDecoder({ codegen }).decodeState(snap.subarray(0, snap.length - 1))).toThrow("malformed")
      // a type table entry that is not a string
      const types = new PatchEncoder({ codegen, types: { T: ["a"] } }).reset({ a: 1 })
      const broken = types.slice()
      broken[3] = 0x05
      expect(() => new PatchDecoder({ codegen }).decodeState(broken)).toThrow("malformed")
    })
  })

  describe("shared code and writers", () => {
    test("generated code is shared by types with the same props only", () => {
      for (const codegen of [true, false]) {
        const a = new PatchEncoder({ codegen, types: { T: ["a\0b"] } })
        const b = new PatchEncoder({ codegen, types: { T: ["a", "b"] } })
        expect(new PatchDecoder({ codegen }).decodeState(a.reset({ "a\0b": 1 }))).toStrictEqual({ "a\0b": 1 })
        expect(new PatchDecoder({ codegen }).decodeState(b.reset({ a: 1, b: 2 }))).toStrictEqual({ a: 1, b: 2 })
      }
    })

    test("an encode called from a toJSON inside another encode", () => {
      const inner = new PatchEncoder({ codegen })
      inner.reset({ x: 1 })
      let nested: Uint8Array | undefined
      const outer = new PatchEncoder({ codegen })
      outer.reset({ a: 1 })
      const msg = outer.encode({ op: "replace", path: "/a", value: { toJSON: () => { nested = inner.encode({ op: "replace", path: "/x", value: 2 }); return 5 } } })
      const again = outer.encode({ op: "replace", path: "/a", value: { toJSON: () => { nested = inner.encode({ op: "replace", path: "/x", value: 3 }); return 6 } } })
      const value = outer.encodeValue({ toJSON: () => inner.encodeValue(7) })
      const dec = new PatchDecoder({ codegen })
      dec.decodeState(new PatchEncoder({ codegen }).reset({ a: 1 }))
      expect(dec.decode(msg)).toStrictEqual([{ op: "replace", path: "/a", value: 5 }])
      expect(dec.decode(again)).toStrictEqual([{ op: "replace", path: "/a", value: 6 }])
      const innerDec = new PatchDecoder({ codegen })
      innerDec.decodeState(new PatchEncoder({ codegen }).reset({ x: 1 }))
      expect(innerDec.decode(nested!)).toStrictEqual([{ op: "replace", path: "/x", value: 3 }])
      expect(decodeValue(value)).toStrictEqual(new Uint8Array([7]))
    })
  })
})
