// Float scratch shared by the writer and the reader: bytes are copied in little-endian order whatever the
// platform's byte order. The Float32Array covers the first 4 bytes of the same buffer; on big-endian platforms
// those are the float32 bytes too, so the same permutation of 4 applies.

export const f64 = new Float64Array(1)
export const f32 = new Float32Array(f64.buffer, 0, 1)
/** the scratch bytes */
export const fb = new Uint8Array(f64.buffer)

/** @internal (exported for tests) byte permutation that turns the platform's float bytes into little-endian order */
export const byteOrder = (littleEndian: boolean, size: number): number[] =>
  Array.from({ length: size }, (_, i) => littleEndian ? i : size - 1 - i)

/** @internal (exported for tests) */
export const isLittleEndian = (): boolean => new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

const LE = isLittleEndian()
const o8 = byteOrder(LE, 8)
const o4 = byteOrder(LE, 4)

// one const per position: the copy loops become straight-line code with constant indexes
export const A0 = o8[0]!, A1 = o8[1]!, A2 = o8[2]!, A3 = o8[3]!, A4 = o8[4]!, A5 = o8[5]!, A6 = o8[6]!, A7 = o8[7]!
export const B0 = o4[0]!, B1 = o4[1]!, B2 = o4[2]!, B3 = o4[3]!
