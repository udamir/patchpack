'use strict'

import { Encoder, decode, DecodeKeyCache } from "../src/mxpack"

const encoder = new Encoder()

function array(length: number) {
  const arr = new Array(length)
  for (let i = 0; i < arr.length; i++) {
    arr[i] = 0
  }
  return arr
}

function map(length: number) {
  const result: any = {}
  for (let i = 0; i < length; i++) {
    result[i + ''] = 0
  }
  return result
}

function checkDecode(value: any, hex: string) {
  const decodedValue = decode(Buffer.from(hex, 'hex'))
  expect(decodedValue).toStrictEqual(value)
}

function checkEncode(value: any, hex: string) {
  const encodedHex = encoder.encode(value).toString('hex')
  expect(encodedHex).toEqual(hex)
}

function check(value: any, hex: string) {
  checkEncode(value, hex)
  checkDecode(value, hex)

  // And full circle for fun
  expect(decode(encoder.encode(value))).toStrictEqual(value)
}

describe('mxpack', () => {

  test('positive fixint', () => {
    check(0x00, '00')
    check(0x44, '44')
    check(0x7f, '7f')
  })

  test('negative fixint', () => {
    check(-0x01, 'ff')
    check(-0x10, 'f0')
    check(-0x20, 'e0')
  })

  test('fixmap', () => {
    check({}, '80')
    check({ a: 1, b: 2, c: 3 }, '83a16101a16202a16303')
  })

  test('fixarray', () => {
    check([], '90')
    check([1, 2, 3, 4], '9401020304')
  })

  test('fixstr', () => {
    check('', 'a0')
    check('hello', 'a568656c6c6f')
  })

  test('nil', () => {
    check(null, 'c0')
  })

  test('false', () => {
    check(false, 'c2')
  })

  test('true', () => {
    check(true, 'c3')
  })

  test('bin 8', () => {
    check(Buffer.allocUnsafe(0), 'c4' + '00')
    check(Buffer.from([0]), 'c4' + '01' + '00')
    check(Buffer.from('hello'), 'c4' + '05' + '68656c6c6f')
  })

  test('bin 16', () => {
    check(Buffer.from('a'.repeat(256)), 'c5' + '0100' + '61'.repeat(256))
  })

  test('bin 32', () => {
    check(Buffer.from('a'.repeat(65536)), 'c6' + '00010000' + '61'.repeat(65536))
  })

  // test('ext 8', () => {
  //   checkDecode([127, Buffer.from('hello')], 'c7' + '05' + '7f' + '68656c6c6f')
  //   check(Uint8Array.of(1, 2, 3, 4).buffer, 'c7' + '04' + '00' + '01020304')
  // })

  // test('ext 16', () => {
  //   checkDecode([1, Buffer.from('a'.repeat(256))], 'c8' + '0100' + '01' + '61'.repeat(256))
  //   const a = new Uint8Array(256)
  //   a.fill(8)
  //   check(a.buffer, 'c8' + '0100' + '00' + '08'.repeat(256))
  // })

  // test('ext 32', () => {
  //   checkDecode([-128, Buffer.from('a'.repeat(65536))], 'c9' + '00010000' + '80' + '61'.repeat(65536))
  //   const a = new Uint8Array(65536)
  //   a.fill(9)
  //   check(a.buffer, 'c9' + '00010000' + '00' + '09'.repeat(65536))
  // })

  // float 32
  // JavaScript doesn't support single precision floating point numbers

  test('float 32', () => {
    const buf = Buffer.allocUnsafe(5)
    buf.writeUInt8(0xca, 0)
    buf.writeFloatBE(0.5, 1)
    checkDecode(0.5, buf.toString('hex'))
  })

  test('float 64', () => {
    check(1.1, 'cb' + '3ff199999999999a')
    check(1234567891234567.5, 'cb' + '43118b54f26ebc1e')
    check(Infinity, 'cb' + '7ff0000000000000')
    check(-Infinity, 'cb' + 'fff0000000000000')
    check(NaN, 'cb' + '7ff8000000000000')
  })

  test('uint 8', () => {
    check(128, 'cc80')
    check(255, 'ccff')
  })

  test('uint 16', () => {
    check(256, 'cd0100')
    check(65535, 'cdffff')
  })

  test('uint 32', () => {
    check(65536, 'ce00010000')
    check(4294967295, 'ceffffffff')
  })

  test('uint 64', () => {
    check(4294967296, 'cf0000000100000000')
    check(Math.pow(2, 53) - 1, 'cf001fffffffffffff')
    // unsafe unsigned integer
    check(Math.pow(2, 63), 'cf8000000000000000')
    check(Math.pow(2, 63) + 1024, 'cf8000000000000000')
  })

  // NOTE: We'll always encode a positive number as a uint, but we should be
  // able to decode a positive int value

  test('int 8', () => {
    checkDecode(127, 'd07f')
    checkDecode(32, 'd020')
    checkDecode(1, 'd001')
    checkDecode(0, 'd000')
    checkDecode(-1, 'd0ff')
    check(-33, 'd0df')
    check(-128, 'd080')
  })

  test('int 16', () => {
    checkDecode(32767, 'd17fff')
    checkDecode(128, 'd10080')
    checkDecode(1, 'd10001')
    checkDecode(0, 'd10000')
    checkDecode(-1, 'd1ffff')
    check(-129, 'd1ff7f')
    check(-32768, 'd18000')
  })

  test('int 32', () => {
    checkDecode(2147483647, 'd27fffffff')
    checkDecode(32768, 'd200008000')
    checkDecode(1, 'd200000001')
    checkDecode(0, 'd200000000')
    checkDecode(-1, 'd2ffffffff')
    check(-32769, 'd2ffff7fff')
    check(-2147483648, 'd280000000')
  })

  test('int 64', () => {
    checkDecode(Math.pow(2, 53), 'd30020000000000000')
    checkDecode(4294967296, 'd30000000100000000')
    checkDecode(1, 'd30000000000000001')
    checkDecode(0, 'd30000000000000000')
    checkDecode(-1, 'd3ffffffffffffffff')
    check(-2147483649, 'd3ffffffff7fffffff')
    check(-4294967297, 'd3fffffffeffffffff')
    check(-65437650001231, 'd3ffffc47c1c1de2b1')
    check(-1111111111111111, 'd3fffc0d7348ea8e39')
    check(-1532678092380345, 'd3fffa8e0992bfa747')
    check(-4503599627370496, 'd3fff0000000000000')
    check(-7840340234323423, 'd3ffe42540896a3a21')
    // Minimum safe signed integer
    check(-Math.pow(2, 53) + 1, 'd3ffe0000000000001')
    // unsafe signed integer
    check(-Math.pow(2, 63), 'd38000000000000000')
    check(-Math.pow(2, 63) - 1024, 'd38000000000000000')
  })

  test('fixext 1 / undefined', () => {
    check(undefined, 'd40000')
    checkDecode([127, Buffer.from('a')], 'd4' + '7f' + '61')
  })

  test('fixext 2', () => {
    checkDecode([127, Buffer.from('ab')], 'd5' + '7f' + '6162')
  })

  test('fixext 4', () => {
    checkDecode([127, Buffer.from('abcd')], 'd6' + '7f' + '61626364')
  })

  test('fixext 8 / Date', () => {
    check(new Date(0), 'd7000000000000000000')
    check(new Date('1956-06-17T00:00:00.000Z'), 'd700ffffff9c80e28800')
    check(new Date('1970-01-01T00:00:00.000Z'), 'd7000000000000000000')
    check(new Date('2000-06-13T00:00:00.000Z'), 'd700000000dfb7629c00')
    check(new Date('2005-12-31T23:59:59.999Z'), 'd7000000010883436bff')
    check(new Date('2140-01-01T13:14:15.678Z'), 'd700000004e111a31efe')
    checkDecode([127, Buffer.from('abcd'.repeat(2))], 'd7' + '7f' + '61626364'.repeat(2))
  })

  test('fixext 16', () => {
    checkDecode([-128, Buffer.from('abcd'.repeat(4))], 'd8' + '80' + '61626364'.repeat(4))
  })

  test('str 8', () => {
    check('α', 'a2ceb1')
    check('亜', 'a3e4ba9c')
    check('\uD83D\uDC26', 'a4f09f90a6')
    check('a'.repeat(32), 'd9' + '20' + '61'.repeat(32))
    check('a'.repeat(255), 'd9' + 'ff' + '61'.repeat(255))
  })

  test('str 16', () => {
    check('a'.repeat(256), 'da' + '0100' + '61'.repeat(256))
    check('a'.repeat(65535), 'da' + 'ffff' + '61'.repeat(65535))
  })

  test('str 32', () => {
    check('a'.repeat(65536), 'db' + '00010000' + '61'.repeat(65536))
  })

  test('array 16', () => {
    check(array(16), 'dc' + '0010' + '00'.repeat(16))
    check(array(65535), 'dc' + 'ffff' + '00'.repeat(65535))
  })

  test('array 32', () => {
    check(array(65536), 'dd' + '00010000' + '00'.repeat(65536))
  })

  test('map 16', () => {
    check(
      { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, a: 10, b: 11, c: 12, d: 13, e: 14, f: 15 },
      'de' + '0010' + 'a13000a13101a13202a13303a13404a13505a13606a13707a13808a13909a1610aa1620ba1630ca1640da1650ea1660f'
    )
    const map16 = map(65535)
    const encoded = encoder.encode(map16)
    expect(encoded.toString('hex', 0, 3)).toEqual('deffff')
    expect(decode(encoded)).toStrictEqual(map16)
  })

  test('map 32', () => {
    const map32 = map(65536)
    const encoded = encoder.encode(map32)
    expect(encoded.toString('hex', 0, 5)).toEqual('df00010000')
    expect(decode(encoded)).toStrictEqual(map32)
  })

  test('toJSON', () => {
    const obj = {
      a: 'b',
      toJSON () {
        return 'c'
      }
    }
    expect(encoder.encode(obj)).toStrictEqual(encoder.encode('c'))
  })

  test('all formats', () => {
    const expected = {
      unsigned: [1, 2, 3, 4, { b: { c: [128, 256, 65536, 4294967296] } }],
      signed: [-1, -2, -3, -4, { b: { c: [-33, -129, -32769, -2147483649] } }],
      bin: [Buffer.from('abc'), Buffer.from('a'.repeat(256)), Buffer.from('c'.repeat(65536))],
      str: ['abc', 'g'.repeat(32), 'h'.repeat(256), 'i'.repeat(65536)],
      array: [[], array(16), array(65536)],
      map: {} as any,
      nil: null,
      bool: { 'true': true, 'false': false, both: [true, false, false, false, true] },
      fixext: [undefined, new Date('2140-01-01T13:14:15.678Z'), undefined, new Date('2005-12-31T23:59:59.999Z')],
      map16: {},
      map32: {},
    }
    expected.map['a'.repeat(32)] = { a: 'a', b: 'b', c: 'c' }
    expected.map['b'.repeat(256)] = { a: { b: 1, c: 1, d: 1, e: { f: { g: 2, h: 2 } } } }
    expected.map['c'.repeat(65536)] = [{ a: { b: 1, c: 1, d: 1, e: { f: [{ g: 2, h: 2 }] } } }]
    expected.map16 = map(65535)
    expected.map32 = map(65536)

    expect(decode(encoder.encode(expected))).toStrictEqual(expected)
  })

  test('10000', () => {
    const fixture = require('./fixtures/10000.json')

    expect(decode(encoder.encode(fixture))).toStrictEqual(fixture)
  })
})

describe('DecodeKeyCache', () => {
  test('should get/set values', () => {
    const cache = new DecodeKeyCache()
    cache.set(Buffer.from([1, 1]), 0, 2, '11')
    cache.set(Buffer.from([1, 2]), 0, 2, '12')
    cache.set(Buffer.from([1, 2, 3]), 0, 3, '123')
    cache.set(Buffer.from([1, 2, 3, 4]), 1, 2, '23')

    expect(cache.get(Buffer.from([1, 1]), 0, 2)).toEqual('11')
    expect(cache.get(Buffer.from([1, 2, 3, 4]), 0, 2)).toEqual('12')
    expect(cache.get(Buffer.from([0, 1, 2, 3, 4]), 2, 2)).toEqual('23')
    expect(cache.get(Buffer.from([1, 3]), 0, 1)).toEqual(false)
    expect(cache.get(null, 0, 17)).toEqual(false)
  })

  test('should respect maxLength limit', () => {
    const cache = new DecodeKeyCache({ maxLength: 3 })
    cache.set(Buffer.from([1]), 0, 1, '1')
    cache.set(Buffer.from([1, 2]), 0, 2, '12')
    cache.set(Buffer.from([1, 2, 3]), 0, 3, '123')
    cache.set(Buffer.from([1, 2, 3, 4]), 0, 4, '1234')

    expect(cache.size).toEqual(3)
    expect(cache.get(Buffer.from([1, 2, 3, 4]), 0, 4)).toEqual(false)
  })

  test('should respect maxSize limit', () => {
    const cache = new DecodeKeyCache({ maxSize: 2 })
    cache.set(Buffer.from([1]), 0, 1, '1')
    cache.set(Buffer.from([1, 2]), 0, 2, '12')
    cache.set(Buffer.from([1, 2, 3]), 0, 3, '123')
    cache.set(Buffer.from([1, 2, 3, 4]), 0, 4, '1234')

    expect(cache.size).toEqual(2)
    expect(cache.get(Buffer.from([1, 2, 3]), 0, 3)).toEqual(false)
  })
})
