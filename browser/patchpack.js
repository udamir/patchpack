/* patchpack@1.0.0 | MIT */
"use strict";
var patchpack = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/index.ts
  var index_exports = {};
  __export(index_exports, {
    PatchDecoder: () => PatchDecoder,
    PatchEncoder: () => PatchEncoder,
    PatchPack: () => PatchPack,
    PatchpackError: () => PatchpackError,
    applyDecodedPatches: () => applyDecodedPatches,
    decodeValue: () => decodeValue,
    encodeValue: () => encodeValue
  });

  // src/codec/tags.ts
  var FIXINT_MAX = 127;
  var FIXSTR = 128;
  var FIXSTR_MAX = 31;
  var FIXTYPED = 160;
  var FIXARRAY = 176;
  var FIXMAP = 208;
  var FIXNEG = 224;
  var FIXNEG_MIN = -32;
  var FIX_COUNT_MAX = 15;
  var FIXSTR_MASK = 31;
  var FIX_COUNT_MASK = 15;
  var NULL = 192;
  var UNDEF = 193;
  var FALSE = 194;
  var TRUE = 195;
  var STR = 196;
  var UINT = 197;
  var NEGINT = 198;
  var FLOAT32 = 199;
  var FLOAT64 = 200;
  var TYPED = 201;
  var ARRAY = 202;
  var MAP = 203;
  var DATE = 204;
  var BINARY = 205;
  var DECLARED = 206;
  var KEY_HOLE = 0;
  var literalToken = (n) => (n + 1) * 2;
  var refToken = (id) => id * 2 + 1;
  var tokenLength = (token) => token / 2 - 1;
  var isRefToken = (token) => (token & 1) === 1;
  var tokenId = (token) => (token - 1) / 2;
  var OP_SHIFT = 5;
  var OP_ADD = 0;
  var OP_REPLACE = 1;
  var OP_REMOVE = 2;
  var OP_ADD_KEY = 3;
  var OP_REPLACE_OLD = 4;
  var OP_REMOVE_OLD = 5;
  var OP_OLD_OFFSET = 3;
  var SAME_PARENT = 16;
  var INDEX_MASK = 15;
  var INDEX_ESCAPE = 15;
  var SNAPSHOT = 240;
  var F_TYPES = 1;
  var F_STRINGS = 2;
  var F_KEYS = 4;
  var F_IDS = 8;
  var F_POOL = 16;
  var F_MAXKEYS = 32;
  var F_ADDKEYS = 64;
  var F_FINGERPRINT = 128;
  var F_EPOCH = 256;
  var EPOCH_MASK = 255;
  var MAX_KEY_LENGTH = 64;
  var DEFAULT_MAX_KEYS = 4096;
  var MAX_DEPTH = 500;
  var COMPACT_MIN_HOLES = 16;
  var NODE_ID_LIMIT = 2147483647;
  var MIN_FREE_IDS = 1 << 16;
  var FREE_IDS_PER_BYTE = 1;
  var freeIdAllowance = (messageLength) => Math.max(MIN_FREE_IDS, FREE_IDS_PER_BYTE * messageLength);

  // src/limits.ts
  var DEFAULT_MAX_ARRAY_LENGTH = 2 ** 28;
  var MAX_OPTION_VALUE = 2 ** 32;
  var MAX_TYPES = 65536;
  var CHUNK = 65536;
  var RETAINED_LEVELS = 4;
  var MAX_RETAINED_WRITER = 1 << 22;
  var SCAN_SLOTS = 8;
  var SCAN_PROPS = 16;
  var MAX_SHAPES = 4096;
  var MAX_COMPILED_PROPS = 64;
  var MAX_COMPILED_PEER_JSON = 2048;
  var COMPILE_AFTER = 8;
  var MAX_CACHED = 1024;
  var MAX_CACHED_PER_TABLE = 256;
  var MAX_CACHED_PER_PEER_TABLE = 32;
  var MAX_CACHED_FOR_PEERS = 256;
  var SHORT_ENCODE = 64;
  var SHORT_DECODE = 16;

  // src/errors.ts
  var PatchpackError = class extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  Object.defineProperty(PatchpackError.prototype, "name", { __proto__: null, value: "PatchpackError", writable: true, configurable: true });
  function fail(code, message) {
    throw new PatchpackError(code, message);
  }
  function malformed(what, offset) {
    throw new PatchpackError("MALFORMED", `Cannot decode ${what}: malformed message (at byte ${offset})`);
  }
  var RESYNC = "decoder out of sync, request a new snapshot";

  // src/codec/binary.ts
  var getter = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
  var TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype);
  var SHARED_PROTO = typeof SharedArrayBuffer === "function" ? SharedArrayBuffer.prototype : null;
  var typedArrayName = getter(TYPED_ARRAY_PROTO, Symbol.toStringTag);
  var typedBuffer = getter(TYPED_ARRAY_PROTO, "buffer");
  var typedOffset = getter(TYPED_ARRAY_PROTO, "byteOffset");
  var typedLength = getter(TYPED_ARRAY_PROTO, "byteLength");
  var viewBuffer = getter(DataView.prototype, "buffer");
  var viewOffset = getter(DataView.prototype, "byteOffset");
  var viewLength = getter(DataView.prototype, "byteLength");
  var bufferLength = getter(ArrayBuffer.prototype, "byteLength");
  var sharedLength = SHARED_PROTO === null ? null : getter(SHARED_PROTO, "byteLength");
  var dateValue = Date.prototype.getTime;
  var typedIncludes = TYPED_ARRAY_PROTO.includes;
  var branded = (v, check) => {
    try {
      check.call(v);
      return true;
    } catch {
      return false;
    }
  };
  var isArrayBuffer = (v) => branded(v, bufferLength);
  var isSharedBuffer = (v) => sharedLength !== null && branded(v, sharedLength);
  var isDate = (v) => branded(v, dateValue);
  var timeOf = (d) => dateValue.call(d);
  var isShared = (v) => isSharedBuffer(typedBuffer.call(v));
  var viewBytes = (v) => {
    if (typedArrayName.call(v) === void 0) {
      return new Uint8Array(viewBuffer.call(v), viewOffset.call(v), viewLength.call(v));
    }
    const n = typedLength.call(v);
    if (n === 0) {
      typedIncludes.call(v, 0);
    }
    return new Uint8Array(typedBuffer.call(v), typedOffset.call(v), n);
  };
  var byteView = (v) => {
    const name = typedArrayName.call(v);
    return name === void 0 || name === "Uint8Array" || name === "Int8Array" || name === "Uint8ClampedArray";
  };
  var inputBytes = (input, what) => (
    // plain: its constructor is Uint8Array (a Buffer's or a subclass's is not; Object.getPrototypeOf here measured
    // 12% slower on decoding small patches); isView: an object that only inherits from Uint8Array.prototype is not
    // one; an empty, detached or out-of-bounds one (length 0) takes the checked path. What the fast path trusts: the
    // own properties of such an input (also of a subclass instance with an own `constructor: Uint8Array`) are not
    // checked, so an own `length`, `subarray` or `slice` is used as it is (the caller's own object lying to it); reading
    // the length through the intrinsic getter instead measured 10% slower on decoding small patches.
    input instanceof Uint8Array && input.constructor === Uint8Array && ArrayBuffer.isView(input) && input.length !== 0 ? input : otherInput(input, what)
  );
  var otherInput = (input, what) => {
    if (typeof input === "object" && input !== null) {
      try {
        if (ArrayBuffer.isView(input)) {
          if (byteView(input)) {
            return viewBytes(input);
          }
        } else if (isArrayBuffer(input) || isSharedBuffer(input)) {
          return new Uint8Array(input);
        }
      } catch {
        return fail("MALFORMED", `Cannot decode ${what}: the buffer is detached or the view is out of its bounds`);
      }
    }
    const got = input === null ? "null" : typeof input === "object" ? Object.prototype.toString.call(input).slice(8, -1) : typeof input;
    return fail("MALFORMED", `Cannot decode ${what}: bytes expected (a Uint8Array, Int8Array, Uint8ClampedArray, DataView, ArrayBuffer or SharedArrayBuffer), got ${got}`);
  };

  // src/codec/utf8.ts
  var textEncoder = new TextEncoder();
  var textDecoder = new TextDecoder("utf-8", { ignoreBOM: true });
  var decodeUtf8 = (b, start, end) => {
    try {
      return textDecoder.decode(b.subarray(start, end));
    } catch {
      return decodeRefused(b, start, end);
    }
  };
  var decodeRefused = (b, start, end) => {
    if (isShared(b)) {
      try {
        return textDecoder.decode(b.slice(start, end));
      } catch {
      }
    }
    return fail("LIMIT", `Cannot decode a string of ${end - start} bytes: longer than this engine's longest string`);
  };
  var asciiPrefix = (buf, p, s, n) => {
    let i = 0;
    for (; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c >= 128) {
        break;
      }
      buf[p + i] = c;
    }
    return i;
  };
  var utf8Write = (buf, p, s, i, n) => {
    for (; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c < 128) {
        buf[p++] = c;
      } else if (c < 2048) {
        buf[p++] = 192 | c >> 6;
        buf[p++] = 128 | c & 63;
      } else if (c < 55296 || c > 57343) {
        buf[p++] = 224 | c >> 12;
        buf[p++] = 128 | c >> 6 & 63;
        buf[p++] = 128 | c & 63;
      } else {
        const d = c < 56320 && i + 1 < n ? s.charCodeAt(i + 1) : 0;
        if (d >= 56320 && d <= 57343) {
          const cp = 65536 + (c - 55296 << 10) + (d - 56320);
          buf[p++] = 240 | cp >> 18;
          buf[p++] = 128 | cp >> 12 & 63;
          buf[p++] = 128 | cp >> 6 & 63;
          buf[p++] = 128 | cp & 63;
          i++;
        } else {
          buf[p++] = 239;
          buf[p++] = 191;
          buf[p++] = 189;
        }
      }
    }
    return p;
  };
  var utf8Length = (s) => {
    const n = s.length;
    let len = n;
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c < 128) {
        continue;
      }
      if (c < 2048) {
        len += 1;
        continue;
      }
      if (c >= 55296 && c < 56320 && i + 1 < n) {
        const d = s.charCodeAt(i + 1);
        if (d >= 56320 && d <= 57343) {
          len += 2;
          i++;
          continue;
        }
      }
      len += 2;
    }
    return len;
  };
  var wellFormed = (s) => {
    const n = s.length;
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i);
      if ((c & 63488) !== 55296) {
        continue;
      }
      if (c >= 56320 || i + 1 === n) {
        return false;
      }
      const d = s.charCodeAt(++i);
      if (d < 56320 || d > 57343) {
        return false;
      }
    }
    return true;
  };
  var asciiRead = (b, p, n) => {
    switch (n) {
      case 0:
        return "";
      case 1:
        return String.fromCharCode(b[p]);
      case 2:
        return String.fromCharCode(b[p], b[p + 1]);
      case 3:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2]);
      case 4:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
      case 5:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4]);
      case 6:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5]);
      case 7:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6]);
      case 8:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
      case 9:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7], b[p + 8]);
      case 10:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7], b[p + 8], b[p + 9]);
      case 11:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7], b[p + 8], b[p + 9], b[p + 10]);
      case 12:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7], b[p + 8], b[p + 9], b[p + 10], b[p + 11]);
      case 13:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7], b[p + 8], b[p + 9], b[p + 10], b[p + 11], b[p + 12]);
      case 14:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7], b[p + 8], b[p + 9], b[p + 10], b[p + 11], b[p + 12], b[p + 13]);
      case 15:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7], b[p + 8], b[p + 9], b[p + 10], b[p + 11], b[p + 12], b[p + 13], b[p + 14]);
      case 16:
        return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5], b[p + 6], b[p + 7], b[p + 8], b[p + 9], b[p + 10], b[p + 11], b[p + 12], b[p + 13], b[p + 14], b[p + 15]);
      default:
        return String.fromCharCode.apply(null, b.subarray(p, p + n));
    }
  };
  var asciiScan = (b, p, n) => {
    let i = 0;
    while (i < n && b[p + i] < 128) {
      i++;
    }
    return i;
  };

  // src/codec/float.ts
  var f64 = new Float64Array(1);
  var f32 = new Float32Array(f64.buffer, 0, 1);
  var fb = new Uint8Array(f64.buffer);
  var byteOrder = (littleEndian, size) => Array.from({ length: size }, (_, i) => littleEndian ? i : size - 1 - i);
  var isLittleEndian = () => new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  var LE = isLittleEndian();
  var o8 = byteOrder(LE, 8);
  var o4 = byteOrder(LE, 4);
  var A0 = o8[0];
  var A1 = o8[1];
  var A2 = o8[2];
  var A3 = o8[3];
  var A4 = o8[4];
  var A5 = o8[5];
  var A6 = o8[6];
  var A7 = o8[7];
  var B0 = o4[0];
  var B1 = o4[1];
  var B2 = o4[2];
  var B3 = o4[3];

  // src/codec/writer.ts
  var EMPTY = new Uint8Array(0);
  var allocBytes = (n) => {
    try {
      return new Uint8Array(n);
    } catch {
      return fail("LIMIT", `Cannot encode: a message of ${n} bytes is more than this engine can allocate`);
    }
  };
  var varintSize = (v) => v < 128 ? 1 : v < 16384 ? 2 : v < 2097152 ? 3 : v < 268435456 ? 4 : v < 34359738368 ? 5 : 1 + varintSize(Math.floor(v / 128));
  var Writer = class {
    constructor(min = CHUNK, chunked = true) {
      this.min = min;
      this.chunked = chunked;
      this.buf = EMPTY;
      this.pos = 0;
      this.start = 0;
    }
    /** makes room for n more bytes */
    ensure(n) {
      if (this.pos + n > this.buf.length) {
        this.grow(n);
      }
    }
    /**
     * makes room for `extra` bytes and then the UTF-8 of `s` (`n` UTF-16 units): 3 bytes per unit, or its exact UTF-8
     * length when the engine cannot allocate that (an ASCII string needs a third), so that LIMIT means the string itself
     * does not fit
     */
    ensureUtf8(extra, s, n) {
      if (this.pos + extra + 3 * n > this.buf.length) {
        this.growUtf8(extra, s, n);
      }
    }
    growUtf8(extra, s, n) {
      try {
        this.grow(extra + 3 * n);
      } catch {
        this.grow(extra + utf8Length(s));
      }
    }
    grow(n) {
      const used = this.pos - this.start;
      const need = used + n;
      let next;
      try {
        next = new Uint8Array(need <= this.min ? this.min : need * 2);
      } catch {
        next = allocBytes(need);
      }
      if (used > 0) {
        if (this.buf.length === 0) {
          fail("UNSUPPORTED", "Cannot encode: the output buffer was transferred during encoding");
        }
        next.set(this.buf.subarray(this.start, this.pos));
      }
      this.buf = next;
      this.pos = used;
      this.start = 0;
    }
    /** returns the bytes written since the last finish as a view, and starts a new message */
    finish() {
      if (this.pos === this.start) {
        return new Uint8Array(0);
      }
      if (this.buf.length === 0) {
        fail("UNSUPPORTED", "Cannot encode: the output buffer was transferred during encoding");
      }
      if (this.buf.length > this.min && this.chunked) {
        const out = allocBytes(this.pos - this.start);
        out.set(this.buf.subarray(this.start, this.pos));
        this.buf = EMPTY;
        this.pos = 0;
        this.start = 0;
        return out;
      }
      const view = this.buf.subarray(this.start, this.pos);
      this.start = this.pos;
      return view;
    }
    /** drops the bytes of an unfinished message */
    rewind() {
      if (this.buf.length === 0) {
        this.start = 0;
      }
      this.pos = this.start;
    }
    /** restarts a private writer at offset 0, keeping its buffer unless it is larger than `max` */
    reset(max) {
      if (this.buf.length > max) {
        this.buf = EMPTY;
      }
      this.pos = 0;
      this.start = 0;
    }
    u8(b) {
      this.ensure(1);
      this.buf[this.pos++] = b;
    }
    /** unsigned varint, v < 2^53 */
    varint(v) {
      this.ensure(8);
      const b = this.buf;
      let p = this.pos;
      if (v > 2147483647) {
        const hi = Math.floor(v / 268435456);
        let lo = v - hi * 268435456;
        b[p++] = lo & 127 | 128;
        lo >>>= 7;
        b[p++] = lo & 127 | 128;
        lo >>>= 7;
        b[p++] = lo & 127 | 128;
        lo >>>= 7;
        b[p++] = lo | 128;
        v = hi;
      }
      while (v > 127) {
        b[p++] = v & 127 | 128;
        v >>>= 7;
      }
      b[p++] = v;
      this.pos = p;
    }
    /** a tag with a count folded into it (fixed form, count <= 15) or followed by a varint count */
    header(fixTag, tag, n) {
      if (n <= FIX_COUNT_MAX) {
        this.u8(fixTag | n);
      } else {
        this.u8(tag);
        this.varint(n);
      }
    }
    /** header of a typed object: the type index */
    typed(ti) {
      this.header(FIXTYPED, TYPED, ti);
    }
    bytes(src) {
      this.ensure(src.length);
      this.buf.set(src, this.pos);
      this.pos += src.length;
    }
    /** a number with the smallest tag that keeps it exact */
    num(v) {
      if ((v >= 268435456 || v < -268435456) && Math.fround(v) === v) {
        this.float32(v);
        return;
      }
      if ((v | 0) === v) {
        if (v >= 0) {
          if (v <= FIXINT_MAX) {
            this.u8(v);
            return;
          }
          this.ensure(6);
          this.buf[this.pos++] = UINT;
          this.varint(v);
        } else if (v >= FIXNEG_MIN) {
          this.u8(FIXNEG | v - FIXNEG_MIN);
        } else {
          this.ensure(6);
          this.buf[this.pos++] = NEGINT;
          this.varint(-v - 1);
        }
      } else if (Math.floor(v) === v && v < 2 ** 53 && v > -(2 ** 53)) {
        this.ensure(9);
        if (v > 0) {
          this.buf[this.pos++] = UINT;
          this.varint(v);
        } else {
          this.buf[this.pos++] = NEGINT;
          this.varint(-v - 1);
        }
      } else if (Math.fround(v) === v) {
        this.float32(v);
      } else {
        this.f64(FLOAT64, v);
      }
    }
    float32(v) {
      this.ensure(5);
      f32[0] = v;
      const b = this.buf;
      const p = this.pos;
      b[p] = FLOAT32;
      b[p + 1] = fb[B0];
      b[p + 2] = fb[B1];
      b[p + 3] = fb[B2];
      b[p + 4] = fb[B3];
      this.pos = p + 5;
    }
    /** tag + float64 */
    f64(tag, v) {
      this.ensure(9);
      f64[0] = v;
      const b = this.buf;
      const p = this.pos;
      b[p] = tag;
      b[p + 1] = fb[A0];
      b[p + 2] = fb[A1];
      b[p + 3] = fb[A2];
      b[p + 4] = fb[A3];
      b[p + 5] = fb[A4];
      b[p + 6] = fb[A5];
      b[p + 7] = fb[A6];
      b[p + 8] = fb[A7];
      this.pos = p + 9;
    }
    date(d) {
      this.f64(DATE, timeOf(d));
    }
    /** a binary value: its bytes */
    binary(bytes) {
      this.u8(BINARY);
      this.varint(bytes.length);
      this.bytes(bytes);
    }
    /** inline string: tag with the UTF-16 length up to 31 units, else 0xC4 + UTF-8 byte length */
    str(s) {
      const n = s.length;
      if (n > FIXSTR_MAX) {
        this.longStr(s, n);
        return;
      }
      this.ensure(1 + 3 * n);
      const b = this.buf;
      const p = this.pos;
      b[p] = FIXSTR | n;
      const i = asciiPrefix(b, p + 1, s, n);
      this.pos = i < n ? utf8Write(b, p + 1 + i, s, i, n) : p + 1 + n;
    }
    longStr(s, n) {
      const max = 3 * n;
      const reserved = varintSize(max);
      this.ensureUtf8(1 + reserved, s, n);
      const b = this.buf;
      const at = this.pos;
      const body = at + 1 + reserved;
      let end;
      if (n <= SHORT_ENCODE) {
        end = utf8Write(b, body, s, 0, n);
      } else {
        end = body + textEncoder.encodeInto(s, b.subarray(body, body + max)).written;
      }
      const len = end - body;
      const size = varintSize(len);
      if (size < reserved) {
        b.copyWithin(at + 1 + size, body, end);
        end -= reserved - size;
      }
      b[at] = STR;
      this.pos = at + 1;
      this.varint(len);
      this.pos = end;
    }
    /** tag of a pooled string (snapshots): the UTF-16 length; the bytes go to the pool */
    strTag(n) {
      if (n <= FIXSTR_MAX) {
        this.u8(FIXSTR | n);
      } else {
        this.u8(STR);
        this.varint(n);
      }
    }
    /** raw UTF-8 bytes of s, no header */
    utf8(s, n) {
      this.ensureUtf8(0, s, n);
      const b = this.buf;
      const p = this.pos;
      if (n <= SHORT_ENCODE) {
        const i = asciiPrefix(b, p, s, n);
        this.pos = i < n ? utf8Write(b, p + i, s, i, n) : p + n;
      } else {
        this.pos = p + textEncoder.encodeInto(s, b.subarray(p, p + 3 * n)).written;
      }
    }
  };
  var levels = [];
  var level = 0;
  var acquireWriter = () => {
    let w;
    if (level < RETAINED_LEVELS) {
      w = levels[level] ?? (levels[level] = new Writer());
      w.rewind();
    } else {
      w = new Writer();
    }
    level++;
    return w;
  };
  var releaseWriter = () => {
    level--;
  };

  // src/schema/heap.ts
  var IdHeap = class {
    constructor() {
      this.a = new Int32Array(16);
      this.n = 0;
    }
    clear() {
      this.n = 0;
    }
    push(id) {
      if (this.n === this.a.length) {
        const next = new Int32Array(this.n * 2);
        next.set(this.a);
        this.a = next;
      }
      const a = this.a;
      let i = this.n++;
      while (i > 0) {
        const p = i - 1 >> 1;
        if (a[p] <= id) {
          break;
        }
        a[i] = a[p];
        i = p;
      }
      a[i] = id;
    }
    /** removes and returns the lowest id; the heap must not be empty */
    pop() {
      const a = this.a;
      const top = a[0];
      const last = a[--this.n];
      const n = this.n;
      let i = 0;
      for (; ; ) {
        let c = 2 * i + 1;
        if (c >= n) {
          break;
        }
        if (c + 1 < n && a[c + 1] < a[c]) {
          c++;
        }
        if (a[c] >= last) {
          break;
        }
        a[i] = a[c];
        i = c;
      }
      a[i] = last;
      return top;
    }
  };

  // src/schema/pointer.ts
  var escapeKey = (key) => key.indexOf("~") < 0 && key.indexOf("/") < 0 ? key : key.replace(/~/g, "~0").replace(/\//g, "~1");
  var unescapeKey = (segment) => segment.indexOf("~") < 0 ? segment : /~(?![01])/.test(segment) ? void 0 : segment.replace(/~1/g, "/").replace(/~0/g, "~");

  // src/schema/nodes.ts
  var MAX_CLOCK = 2147483647;
  var FREE = 0;
  var TYPED_NODE = 1;
  var MAP_NODE = 2;
  var ARRAY_NODE = 3;
  var ABSENT = -2;
  var tooDeep = (what) => fail("LIMIT", `Cannot ${what}: nested deeper than ${MAX_DEPTH} levels`);
  var MapInfo = class {
    constructor() {
      this.keys = [];
      this.keyIds = [];
      this.holes = 0;
      this.slotOf = null;
    }
  };
  var NO_SLOTS = new MapInfo();
  var NodeTable = class {
    constructor(keys, server) {
      /** Server-side lifetime tokens for prepared fields, allocated only when requested. */
      this.identities = null;
      /**
       * Client path cache: a node's JSON pointer, computed at `pathAt` (a `clock` value). A path changes only when an
       * array on it shifts positions (a middle insert or remove; map and typed segments are fixed), so a cached path is
       * valid while no array ancestor has shifted since. `pathElem` is the node on the path (the node itself or an
       * ancestor) whose parent is the nearest array ancestor (-1: none), and `suffix` the fixed part of the path below
       * that array's index: a path is rebuilt from the array's path, the element's index and the suffix, so a rebuild
       * costs the number of arrays on the path, not its depth. The encoder has no path cache (`paths` and `suffix` stay
       * empty).
       */
      this.refs = null;
      this.server = server;
      this.kind = new Uint8Array(64);
      this.type = new Uint16Array(64);
      this.parent = new Int32Array(64);
      this.pos = new Int32Array(64);
      this.size = new Int32Array(64);
      this.depth = new Uint16Array(64);
      this.kids = new Array(64).fill(null);
      this.maps = new Array(64).fill(null);
      this.paths = server ? [] : new Array(64).fill(null);
      this.suffix = server ? [] : new Array(64).fill(null);
      this.pathAt = new Int32Array(64);
      this.pathElem = new Int32Array(64);
      this.shiftedAt = new Int32Array(64);
      this.clock = 0;
      this.pathsUsed = false;
      this.what = server ? "encode value" : "decode state";
      this.nextId = 0;
      this.live = 0;
      this.root = -1;
      this.heap = new IdHeap();
      this.keys = keys;
      this.stack = new Int32Array(64);
      this.chain = new Int32Array(16);
    }
    /** forgets every node; every id ever used is below nextId (a snapshot sets nextId before it creates nodes) */
    clear() {
      this.identities?.fill(void 0);
      this.kind.fill(0, 0, this.nextId);
      this.kids.fill(null, 0, this.nextId);
      this.maps.fill(null, 0, this.nextId);
      if (this.pathsUsed) {
        this.paths.fill(null, 0, this.nextId);
        this.suffix.fill(null, 0, this.nextId);
        this.pathsUsed = false;
      }
      this.nextId = 0;
      this.live = 0;
      this.root = -1;
      this.heap.clear();
      this.keys.clear();
    }
    /** doubles the capacity, or grows it to exactly n */
    grow(n = this.kind.length * 2) {
      const kind = new Uint8Array(n);
      kind.set(this.kind);
      this.kind = kind;
      const type = new Uint16Array(n);
      type.set(this.type);
      this.type = type;
      const parent = new Int32Array(n);
      parent.set(this.parent);
      this.parent = parent;
      const pos = new Int32Array(n);
      pos.set(this.pos);
      this.pos = pos;
      const size = new Int32Array(n);
      size.set(this.size);
      this.size = size;
      const depth = new Uint16Array(n);
      depth.set(this.depth);
      this.depth = depth;
      const pathAt = new Int32Array(n);
      pathAt.set(this.pathAt);
      this.pathAt = pathAt;
      const pathElem = new Int32Array(n);
      pathElem.set(this.pathElem);
      this.pathElem = pathElem;
      const shiftedAt = new Int32Array(n);
      shiftedAt.set(this.shiftedAt);
      this.shiftedAt = shiftedAt;
      const nulls = new Array(n - this.kids.length).fill(null);
      this.kids = this.kids.concat(nulls);
      this.maps = this.maps.concat(nulls);
      if (!this.server) {
        this.paths = this.paths.concat(nulls);
        this.suffix = this.suffix.concat(nulls);
      }
    }
    /** lowest free id */
    nextFree() {
      if (this.heap.n) {
        return this.heap.pop();
      }
      const id = this.nextId++;
      if (id === this.kind.length) {
        this.grow();
      }
      return id;
    }
    /** creates a node at a given id (`nextFree()` or a snapshot id) and links it into its parent */
    init(id, kind, type, size, parent, pos) {
      const depth = parent < 0 ? 0 : this.depth[parent] + 1;
      if (depth >= MAX_DEPTH) {
        tooDeep(this.what);
      }
      this.kind[id] = kind;
      this.type[id] = type;
      this.size[id] = size;
      this.parent[id] = parent;
      this.pos[id] = pos;
      this.depth[id] = depth;
      this.live++;
      if (kind === MAP_NODE) {
        this.maps[id] = NO_SLOTS;
      }
      if (parent < 0) {
        this.root = id;
        this.pathAt[id] = 0;
        this.pathElem[id] = -1;
      } else {
        this.setKid(parent, pos, id);
      }
    }
    /** the slots of a map node */
    mapOf(id) {
      return this.maps[id];
    }
    /**
     * Live node IDs refer to initialized rows in every parallel column. A null
     * children row represents all scalar positions. Callers validate wire slots
     * or iterate the live row, so indexed reads within it are dense.
     */
    kid(id, pos) {
      const k = this.kids[id];
      return k === null ? -1 : k[pos];
    }
    setKid(id, pos, child) {
      let k = this.kids[id];
      if (k === null) {
        const n = this.kind[id] === MAP_NODE ? this.mapOf(id).keys.length : this.size[id];
        k = this.kids[id] = new Array(n).fill(-1);
      }
      k[pos] = child;
    }
    /** frees the child subtree at a position, if any, and clears an absent mark */
    clearKid(id, pos) {
      const k = this.kids[id];
      if (k !== null && k[pos] !== -1) {
        if (k[pos] >= 0) {
          this.free(k[pos]);
        }
        k[pos] = -1;
      }
    }
    /** frees a subtree: its ids return to the heap and its map slots release their key-table entries */
    free(id) {
      let stack = this.stack;
      stack[0] = id;
      let sp = 1;
      while (sp > 0) {
        const n = stack[--sp];
        const k = this.kids[n];
        if (k !== null) {
          for (let i = 0; i < k.length; i++) {
            if (k[i] >= 0) {
              if (sp === stack.length) {
                const next = new Int32Array(sp * 2);
                next.set(stack);
                stack = this.stack = next;
              }
              stack[sp++] = k[i];
            }
          }
          this.kids[n] = null;
        }
        if (this.kind[n] === MAP_NODE) {
          const keyIds = this.mapOf(n).keyIds;
          for (let i = 0; i < keyIds.length; i++) {
            if (keyIds[i] >= 0) {
              this.keys.release(keyIds[i]);
            }
          }
          this.maps[n] = null;
        }
        if (this.identities) {
          this.identities[n] = void 0;
        }
        if (this.refs) {
          this.refs[n] = void 0;
        }
        this.kind[n] = FREE;
        if (!this.server) {
          this.paths[n] = null;
          this.suffix[n] = null;
        }
        this.live--;
        this.heap.push(n);
      }
    }
    // ------------------------------------------------------------------ arrays
    /** inserts an empty position at i (0 <= i <= size) */
    arrayInsert(id, i) {
      const n = this.size[id]++;
      const k = this.kids[id];
      if (k === null) {
        return;
      }
      if (i === n) {
        k.push(-1);
        return;
      }
      k.splice(i, 0, -1);
      this.shiftedAt[id] = this.tick();
      this.reindex(k, i + 1);
    }
    /** removes position i (its subtree must be freed already) */
    arrayRemove(id, i) {
      this.size[id]--;
      const k = this.kids[id];
      if (k === null) {
        return;
      }
      if (i === k.length - 1) {
        k.pop();
        return;
      }
      k.splice(i, 1);
      this.shiftedAt[id] = this.tick();
      this.reindex(k, i);
    }
    /**
     * the clock value of a new shift. The clock values are stored in Int32 columns: when the clock would pass
     * MAX_CLOCK, the path cache is dropped and the clock starts again (every path is then computed afresh).
     */
    tick() {
      if (this.clock === MAX_CLOCK) {
        this.paths.fill(null, 0, this.nextId);
        this.shiftedAt.fill(0, 0, this.nextId);
        this.clock = 0;
      }
      return ++this.clock;
    }
    reindex(k, from) {
      const pos = this.pos;
      for (let j = from; j < k.length; j++) {
        const c = k[j];
        if (c >= 0) {
          pos[c] = j;
        }
      }
    }
    // ------------------------------------------------------------------ paths
    /** JSON pointer segment of a position */
    segment(types, parent, pos) {
      const kind = this.kind[parent];
      if (kind === TYPED_NODE) {
        return types[this.type[parent]].esc[pos];
      }
      if (kind === MAP_NODE) {
        return escapeKey(this.mapOf(parent).keys[pos]);
      }
      return "" + pos;
    }
    /**
     * whether the cached path of a node (not the root) is still valid: no array on it shifted, and no array's own
     * path was recomputed, since. Each step goes to a strict ancestor and the root's pathElem is -1, so it ends.
     */
    pathValid(id) {
      let at = this.pathAt[id];
      let e = this.pathElem[id];
      while (e >= 0) {
        const a = this.parent[e];
        if (this.shiftedAt[a] > at || this.pathAt[a] > at) {
          return false;
        }
        at = this.pathAt[a];
        e = this.pathElem[a];
      }
      return true;
    }
    /**
     * A node's path, cached, when its cached path is missing or stale: from the path of its nearest array when that one
     * is current, else by rebuildPath
     */
    computePath(types, id) {
      const suffix = this.suffix[id] ?? this.computeSuffix(types, id);
      const e = this.pathElem[id];
      let path;
      if (e < 0) {
        path = suffix;
      } else {
        const a = this.parent[e];
        const above = a === this.root ? "" : this.paths[a];
        if (above === null || a !== this.root && this.pathAt[a] !== this.clock) {
          return this.rebuildPath(types, id);
        }
        path = above + "/" + this.pos[e] + suffix;
      }
      this.setPath(id, path);
      return path;
    }
    /**
     * computePath when the path of the nearest array is not current: the chain of array ancestors is walked up to the
     * first path that is current (computed at this clock), or to the top, then every path on the way down is checked
     * against the one above it and rebuilt from it if needed (from the array's path, the element's index and the
     * suffix). One walk: a rebuild costs the number of arrays on the path (checking each level against the root instead
     * was quadratic in it).
     */
    rebuildPath(types, id) {
      let chain = this.chain;
      let n = 0;
      let c = id;
      let above = "";
      for (; ; ) {
        if (this.suffix[c] === null) {
          this.computeSuffix(types, c);
        }
        if (n === chain.length) {
          const next = new Int32Array(n * 2);
          next.set(chain);
          chain = this.chain = next;
        }
        chain[n++] = c;
        const e = this.pathElem[c];
        if (e < 0) {
          n--;
          above = this.suffix[c];
          if (this.paths[c] === null) {
            this.setPath(c, above);
          }
          break;
        }
        const a = this.parent[e];
        if (a === this.root) {
          break;
        }
        const p = this.paths[a];
        if (p !== null && this.pathAt[a] === this.clock) {
          above = p;
          break;
        }
        c = a;
      }
      while (n > 0) {
        c = chain[--n];
        const e = this.pathElem[c];
        const a = this.parent[e];
        const cached2 = this.paths[c];
        if (cached2 !== null && this.shiftedAt[a] <= this.pathAt[c] && this.pathAt[a] <= this.pathAt[c]) {
          above = cached2;
        } else {
          above = above + "/" + this.pos[e] + this.suffix[c];
          this.setPath(c, above);
        }
      }
      return above;
    }
    setPath(id, path) {
      this.paths[id] = path;
      this.pathAt[id] = this.clock;
      this.pathsUsed = true;
    }
    /** sets pathElem and suffix of a node (and of its ancestors below its nearest array, once per node) */
    computeSuffix(types, id) {
      const p = this.parent[id];
      let suffix;
      if (this.kind[p] === ARRAY_NODE) {
        this.pathElem[id] = id;
        suffix = "";
      } else if (p === this.root) {
        this.pathElem[id] = -1;
        suffix = "/" + this.segment(types, p, this.pos[id]);
      } else {
        const above = this.suffix[p] ?? this.computeSuffix(types, p);
        this.pathElem[id] = this.pathElem[p];
        suffix = above + "/" + this.segment(types, p, this.pos[id]);
      }
      this.suffix[id] = suffix;
      return suffix;
    }
    // ------------------------------------------------------------------ maps
    /** the slots of a map node, to append to: the first slot creates the map's MapInfo */
    ownSlots(id) {
      const m = this.maps[id];
      return m !== NO_SLOTS ? m : this.maps[id] = new MapInfo();
    }
    /** appends a slot for a new key; keyId = key-table id or -1 */
    mapAppend(id, key, keyId) {
      const m = this.ownSlots(id);
      const slot = m.keys.length;
      m.keys.push(key);
      m.keyIds.push(keyId);
      const k = this.kids[id];
      if (k !== null) {
        k.push(-1);
      }
      if (this.server) {
        if (m.slotOf !== null) {
          m.slotOf.set(key, slot);
        } else if (slot >= SCAN_SLOTS) {
          this.buildSlotOf(m);
        }
      }
      return slot;
    }
    /** appends a hole (snapshot decode) */
    mapHole(id) {
      const m = this.ownSlots(id);
      m.keys.push(void 0);
      m.keyIds.push(-1);
      m.holes++;
      const k = this.kids[id];
      if (k !== null) {
        k.push(-1);
      }
    }
    /** server: slot of a key, -1 if absent */
    slotOf(id, key) {
      const m = this.mapOf(id);
      if (m.slotOf !== null) {
        const s = m.slotOf.get(key);
        return s === void 0 ? -1 : s;
      }
      const keys = m.keys;
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] === key) {
          return i;
        }
      }
      return -1;
    }
    /** whether a slot holds a key */
    hasSlot(id, slot) {
      const keys = this.mapOf(id).keys;
      return slot < keys.length && keys[slot] !== void 0;
    }
    /** removes a key: its subtree must be freed already; leaves a hole, then compacts by the shared rule */
    mapRemove(id, slot) {
      const m = this.mapOf(id);
      if (m.slotOf !== null) {
        m.slotOf.delete(m.keys[slot]);
      }
      if (m.keyIds[slot] >= 0) {
        this.keys.release(m.keyIds[slot]);
      }
      m.keys[slot] = void 0;
      m.keyIds[slot] = -1;
      m.holes++;
      if (m.holes >= COMPACT_MIN_HOLES && m.holes * 2 > m.keys.length) {
        this.compact(id, m);
      }
    }
    compact(id, m) {
      const keys = [];
      const keyIds = [];
      const old = this.kids[id];
      const kids = [];
      for (let s = 0; s < m.keys.length; s++) {
        if (m.keys[s] === void 0) {
          continue;
        }
        const slot = keys.length;
        keys.push(m.keys[s]);
        keyIds.push(m.keyIds[s]);
        if (old !== null) {
          const c = old[s];
          kids.push(c);
          if (c >= 0) {
            this.pos[c] = slot;
          }
        }
      }
      m.keys = keys;
      m.keyIds = keyIds;
      m.holes = 0;
      this.kids[id] = old === null ? null : kids;
      if (m.slotOf !== null) {
        m.slotOf = null;
        if (keys.length > SCAN_SLOTS) {
          this.buildSlotOf(m);
        }
      }
    }
    buildSlotOf(m) {
      const map = /* @__PURE__ */ new Map();
      for (let s = 0; s < m.keys.length; s++) {
        const key = m.keys[s];
        if (key !== void 0) {
          map.set(key, s);
        }
      }
      m.slotOf = map;
    }
    /** after a snapshot decode: ids below nextId that are not live are free */
    rebuildFree() {
      this.heap.clear();
      for (let id = 0; id < this.nextId; id++) {
        if (this.kind[id] === FREE) {
          this.heap.push(id);
        }
      }
    }
    /** makes room for ids below n (snapshot decode with explicit ids), exactly: n is bounded by the snapshot size */
    reserve(n) {
      if (this.kind.length < n) {
        this.grow(n);
      }
    }
  };

  // src/schema/keys.ts
  var KeyTable = class {
    constructor(max = DEFAULT_MAX_KEYS) {
      this.str = [];
      this.refs = new Int32Array(16).fill(-1);
      this.count = 0;
      this.max = max;
      this.nextId = 0;
      this.heap = new IdHeap();
    }
    clear() {
      this.str = [];
      this.refs.fill(-1);
      this.count = 0;
      this.nextId = 0;
      this.heap.clear();
    }
    /** whether a new key enters the table (same rule on both sides) */
    accepts(key) {
      return key.length <= MAX_KEY_LENGTH && this.count < this.max;
    }
    /** adds a key with one reference; returns its id */
    add(key) {
      const id = this.heap.n ? this.heap.pop() : this.nextId++;
      this.set(id, key);
      this.refs[id] = 1;
      return id;
    }
    /** stores a key at a given id (snapshot decode) with no references */
    set(id, key) {
      if (id >= this.refs.length) {
        const next = new Int32Array(Math.max(this.refs.length * 2, id + 1)).fill(-1);
        next.set(this.refs);
        this.refs = next;
      }
      while (this.str.length < id) {
        this.str.push("");
      }
      this.str[id] = key;
      this.refs[id] = 0;
      this.count++;
    }
    /** a live entry (a snapshot entry counts from the moment it is read, before its slots are) */
    live(id) {
      return id < this.nextId && this.refs[id] >= 0;
    }
    release(id) {
      if (--this.refs[id] === 0) {
        this.refs[id] = -1;
        this.dropped(this.str[id]);
        this.str[id] = "";
        this.count--;
        this.heap.push(id);
      }
    }
    /** hook for the server table's index */
    dropped(_key) {
    }
    /** after a snapshot decode: ids below nextId without entry are free; false if an entry has no slot */
    rebuildFree() {
      this.heap.clear();
      for (let id = 0; id < this.nextId; id++) {
        if (this.refs[id] === 0) {
          return false;
        }
        if (this.refs[id] < 0) {
          this.heap.push(id);
        }
      }
      return true;
    }
  };
  var ServerKeyTable = class extends KeyTable {
    constructor(max) {
      super(max);
      this.idOf = /* @__PURE__ */ new Map();
    }
    clear() {
      super.clear();
      this.idOf.clear();
    }
    set(id, key) {
      super.set(id, key);
      this.idOf.set(key, id);
    }
    dropped(key) {
      this.idOf.delete(key);
    }
  };

  // src/codegen.ts
  var factory = Function;
  var available;
  var codegenAvailable = () => {
    if (available === void 0) {
      try {
        available = factory("return 1")() === 1;
      } catch {
        available = false;
      }
    }
    return available;
  };
  var q = (name) => JSON.stringify(name);
  var cache = /* @__PURE__ */ new Map();
  var cached = (key, type, name, params, lines) => {
    let f = cache.get(key);
    if (f === void 0) {
      const budget = type.budget;
      if (cache.size >= MAX_CACHED || budget.left <= 0 || budget.shared !== null && budget.shared.left <= 0) {
        type.interpreted = true;
        return null;
      }
      try {
        f = factory(`return function ${name}(${params}) {
${lines().join("\n")}
}`)();
      } catch {
        type.interpreted = true;
        return null;
      }
      cache.set(key, f);
      budget.left--;
      if (budget.shared !== null) {
        budget.shared.left--;
      }
    }
    return f;
  };
  var compileCreate = (type) => cached(`c${type.index}:${JSON.stringify(type.props)}`, type, "create", "e, w, v, parent, pos", () => {
    const lines = [`const id = e.typedNode(w, ${type.index}, ${type.props.length}, parent, pos)`, "let x"];
    type.props.forEach((p, i) => {
      lines.push(`x = v[${q(p)}]`);
      lines.push(`if (typeof x === "string") e.string(w, x); else if (typeof x === "number") w.num(x); else if (typeof x === "object" && x !== null) e.create(w, x, id, ${i}); else e.propPrim(w, x, id, ${i})`);
    });
    return lines;
  });
  var compileVerify = (type) => cached(`v${type.index}:${JSON.stringify(type.props)}`, type, "verify", "e, w, v, id, kids", () => {
    const lines = [`w.typed(${type.index})`, "let x"];
    type.props.forEach((p, i) => {
      lines.push(`x = v[${q(p)}]`);
      lines.push(`if (typeof x === "string") { if (kids !== null && kids[${i}] !== -1) e.mismatch(id, ${i}); e.string(w, x) } else if (typeof x === "number") { if (kids !== null && kids[${i}] !== -1) e.mismatch(id, ${i}); w.num(x) } else if (typeof x === "object" && x !== null) e.verify(w, x, kids === null ? -1 : kids[${i}], id, ${i}); else e.verifyPrim(w, x, kids === null ? -1 : kids[${i}], id, ${i})`);
    });
    return lines;
  });
  var compileDecode = (type) => {
    const json = JSON.stringify(type.props);
    if (type.budget.shared !== null && json.length > MAX_COMPILED_PEER_JSON) {
      type.interpreted = true;
      return null;
    }
    return cached(`d:${json}`, type, "decode", "d, id", () => decodeLines(type.props));
  };
  var decodeLines = (props) => {
    const vars = props.map((_, i) => `a${i}`);
    const lines = props.map((_, i) => `const a${i} = d.readValue(id, ${i})`);
    if (props.length) {
      lines.push(`if (${vars.map((a) => `${a} !== undefined`).join(" && ")}) return {${props.map((p, i) => `${q(p)}: a${i}`).join(", ")}}`);
    }
    lines.push(`if (!d.plain(id)) return d.partial(id, [${vars.join(", ")}])`);
    lines.push("const o = {}");
    props.forEach((p, i) => {
      lines.push(`if (a${i} !== undefined) o[${q(p)}] = a${i}; else d.absent(id, ${i})`);
    });
    lines.push("return o");
    return lines;
  };

  // src/options.ts
  var invalid = (name, value, expected) => fail("INVALID_OPTION", `Invalid option ${name}: ${typeof value === "string" ? JSON.stringify(value) : String(value)} (${expected} expected)`);
  var VALUE_OPTIONS = ["types", "strings"];
  var DECODER_OPTIONS = [...VALUE_OPTIONS, "codegen"];
  var ENCODER_OPTIONS = [...DECODER_OPTIONS, "maxKeys", "maxArrayLength", "sessionCheck"];
  var SNAPSHOT_OPTIONS = ["types"];
  var optionsObject = (options, names) => {
    const out = /* @__PURE__ */ Object.create(null);
    if (options === void 0) {
      return out;
    }
    if (typeof options !== "object" || options === null) {
      return fail("INVALID_OPTION", "Invalid options: an object expected");
    }
    for (const key of Object.keys(options)) {
      if (!names.includes(key)) {
        fail("INVALID_OPTION", `Invalid options: unknown option ${JSON.stringify(key)} (${names.join(", ")} expected)`);
      }
      out[key] = options[key];
    }
    return out;
  };
  var copyArray = (value) => {
    const n = value.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = value[i];
    }
    return out;
  };
  var snapshotTypes = (options) => {
    if (options === void 0) {
      return true;
    }
    const types = optionsObject(options, SNAPSHOT_OPTIONS)["types"];
    if (types !== void 0 && typeof types !== "boolean") {
      invalid("types", types, "true or false");
    }
    return types !== false;
  };
  var countOption = (name, value, fallback) => {
    if (value === void 0) {
      return fallback;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= MAX_OPTION_VALUE) {
      return invalid(name, value, "an integer from 0 to 2^32 - 1");
    }
    return value;
  };
  var boolOption = (name, value) => {
    if (value !== void 0 && typeof value !== "boolean") {
      invalid(name, value, "true or false");
    }
    return value === true;
  };
  var codegenOption = (value) => {
    if (value === false) {
      return false;
    }
    if (value === void 0 || value === "auto") {
      return codegenAvailable();
    }
    if (value !== true) {
      invalid("codegen", value, 'true, false or "auto"');
    }
    if (!codegenAvailable()) {
      fail("INVALID_OPTION", 'Invalid option codegen: true, but code generation is blocked here (new Function is not allowed, e.g. by a Content Security Policy); use "auto" or false');
    }
    return true;
  };
  var stringsOption = (value) => {
    if (value === void 0) {
      return [];
    }
    const strings = Array.isArray(value) ? copyArray(value) : null;
    if (strings === null || !strings.every(isString)) {
      return fail("INVALID_OPTION", "Invalid option strings: an array of strings expected");
    }
    return strings.map((s) => wellFormed(s) ? s : textDecoder.decode(textEncoder.encode(s)));
  };
  var isString = (s) => typeof s === "string";

  // src/schema/descriptor.ts
  var TypeInfo = class {
    constructor(index, name, props, budget) {
      this.index = index;
      this.name = name;
      this.props = props;
      this.interpreted = props.length > MAX_COMPILED_PROPS || props.indexOf("__proto__") >= 0;
      this.json = props.indexOf("toJSON") >= 0;
      this.create = null;
      this.verify = null;
      this.decode = null;
      this.uses = 0;
      this.plainAt = -1;
      this.budget = budget;
      this._esc = null;
      this._index = null;
    }
    /** props escaped as JSON pointer segments */
    get esc() {
      return this._esc ?? (this._esc = this.props.map(escapeKey));
    }
    get propIndex() {
      return this._index ?? (this._index = new Map(this.props.map((p, i) => [p, i])));
    }
  };
  var PEER_BUDGET = { left: MAX_CACHED_FOR_PEERS, shared: null };
  var newBudget = () => ({ left: MAX_CACHED_PER_TABLE, shared: null });
  var newPeerBudget = () => ({ left: MAX_CACHED_PER_PEER_TABLE, shared: PEER_BUDGET });

  // src/schema/registry.ts
  var K_MAP = -1;
  var K_DATE = -2;
  var K_BINARY = -3;
  var K_TOJSON = -4;
  var K_SHAPE = -5;
  var K_IS_DATE = -6;
  var K_IS_VIEW = -7;
  var K_IS_BUFFER = -8;
  var K_IS_SHARED = -9;
  var K_FOREIGN = -10;
  var K_PARTIAL = -16;
  var objectTag = Object.prototype.toString;
  var hasOwn = Object.prototype.hasOwnProperty;
  var OBJECT_PROTO = Object.prototype;
  var protoOf = (v) => Object.getPrototypeOf(v);
  var builtinKind = (proto) => {
    let last = proto;
    for (let p = proto; p !== null; p = protoOf(p)) {
      if (p === Date.prototype) {
        return K_IS_DATE;
      }
      if (p === TYPED_ARRAY_PROTO || p === DataView.prototype) {
        return K_IS_VIEW;
      }
      if (p === ArrayBuffer.prototype) {
        return K_IS_BUFFER;
      }
      if (p === SHARED_PROTO) {
        return K_IS_SHARED;
      }
      last = p;
    }
    return last === Object.prototype ? K_SHAPE : K_FOREIGN;
  };
  var brandKind = (v) => {
    if (ArrayBuffer.isView(v)) {
      return K_BINARY;
    }
    switch (objectTag.call(v)) {
      case "[object Date]":
        return isDate(v) ? K_DATE : K_MAP;
      case "[object ArrayBuffer]":
        return isArrayBuffer(v) ? K_BINARY : K_MAP;
      case "[object SharedArrayBuffer]":
        return isSharedBuffer(v) ? K_BINARY : K_MAP;
      default:
        return K_MAP;
    }
  };
  var protoKeyValue = (v) => {
    for (let o = v; o !== null; o = protoOf(o)) {
      const d = Object.getOwnPropertyDescriptor(o, "__proto__");
      if (d !== void 0) {
        return d.enumerable === true ? v["__proto__"] : void 0;
      }
    }
    return void 0;
  };
  var readProp = (v, prop) => prop === "__proto__" ? protoKeyValue(v) : v[prop];
  var listedProps = (type, v) => {
    const listed = new Array(type.props.length).fill(false);
    const index = type.propIndex;
    for (const k in v) {
      const i = index.get(k);
      if (i !== void 0) {
        listed[i] = true;
      }
    }
    return listed;
  };
  var countKeys = (v) => {
    let n = 0;
    for (const _ in v) {
      n++;
    }
    return n;
  };
  var forInKeys = (v) => {
    const keys = [];
    for (const k in v) {
      keys.push(k);
    }
    return keys;
  };
  var ownValue = (o, key) => {
    const d = Object.getOwnPropertyDescriptor(o, key);
    return d !== void 0 && hasOwn.call(d, "value") ? d.value : void 0;
  };
  var isObjectProto = (o) => {
    if (o === OBJECT_PROTO) {
      return true;
    }
    if (protoOf(o) !== null) {
      return false;
    }
    const c = ownValue(o, "constructor");
    return typeof c === "function" && ownValue(c, "prototype") === o && ownValue(c, "name") === "Object" && typeof ownValue(o, "hasOwnProperty") === "function" && typeof ownValue(o, "isPrototypeOf") === "function";
  };
  var isToJSON = (v, f) => {
    if (typeof f !== "function") {
      return false;
    }
    for (let o = v; o !== null; o = protoOf(o)) {
      if (hasOwn.call(o, "toJSON")) {
        return !isObjectProto(o);
      }
    }
    return true;
  };
  var protoToJSON = (proto) => {
    for (let o = proto; o !== null; o = protoOf(o)) {
      const d = Object.getOwnPropertyDescriptor(o, "toJSON");
      if (d !== void 0) {
        if (isObjectProto(o)) {
          return false;
        }
        return hasOwn.call(d, "value") ? typeof d.value === "function" : true;
      }
    }
    return toJSONMethod(proto) !== void 0;
  };
  var toJSONMethod = (v) => {
    const method = v.toJSON;
    return isToJSON(v, method) ? method : void 0;
  };
  var Shape = class {
    constructor(json) {
      this.next = null;
      this.result = K_SHAPE;
      this.keys = [];
      this.json = json;
    }
  };
  var invalid2 = (message) => fail("INVALID_OPTION", `Invalid option types: ${message}`);
  function checkProps(name, props) {
    const n = props.length;
    if (!wellFormed(name)) {
      invalid2(`type name "${name}" has a lone surrogate`);
    }
    for (let i = 0; i < n; i++) {
      const p = props[i];
      if (typeof p !== "string" || !wellFormed(p)) {
        invalid2(`prop of type "${name}" must be a string without lone surrogates`);
      }
      if (n <= SCAN_PROPS ? props.indexOf(p, i + 1) >= 0 : i === 0 && new Set(props).size !== n) {
        invalid2(`a prop of type "${name}" is declared twice`);
      }
    }
  }
  var constructible = (f) => {
    try {
      Reflect.construct(Object, [], f);
      return true;
    } catch {
      return false;
    }
  };
  var instanceOf = (key, C) => {
    try {
      return new C();
    } catch (e) {
      if (!constructible(C)) {
        return invalid2(`type "${key}" must be an array of prop names or a class (${C.name || key} is not a constructor)`);
      }
      return invalid2(`class type "${key}" must be constructible with no arguments (new ${C.name || key}() threw: ${e instanceof Error ? e.message : String(e)})`);
    }
  };
  var TypeRegistry = class _TypeRegistry {
    constructor(defs, ctors) {
      if (defs.length > MAX_TYPES) {
        invalid2(`${defs.length} types, at most ${MAX_TYPES}`);
      }
      this.types = [];
      this.defs = defs;
      this.ctors = ctors;
      this.protoKinds = null;
      this.lastProto = void 0;
      this.lastKind = K_SHAPE;
      this.prevProto = void 0;
      this.prevKind = K_SHAPE;
      this.props = null;
      this.maxProps = 0;
      this.root = new Shape(false);
      this.shapes = 0;
      this.lastShape = null;
      this.validated = false;
    }
    /**
     * from user type definitions: arrays of props or classes (named by the class name, props of a new instance); the
     * own enumerable keys of `defs`, as for options (inherited ones are not types)
     */
    static from(defs) {
      const types = [];
      const ctors = /* @__PURE__ */ new Map();
      if (defs !== void 0) {
        if (typeof defs !== "object" || defs === null || Array.isArray(defs)) {
          return invalid2("an object of type definitions expected");
        }
        for (const key of Object.keys(defs)) {
          const def = defs[key];
          let name = key;
          let props;
          if (Array.isArray(def)) {
            props = copyArray(def);
          } else if (typeof def === "function") {
            const C = def;
            ctors.set(C.prototype, types.length);
            name = C.name;
            props = Object.getOwnPropertyNames(instanceOf(key, C));
          } else {
            return invalid2(`type "${key}" must be an array of prop names or a class`);
          }
          types.push({ key, name, props });
        }
      }
      return new _TypeRegistry(types, ctors);
    }
    /**
     * checks names and props once per registry (by the codecs, so that constructing a `PatchPack` stays cheap) and
     * creates the types: strings without lone surrogates, no prop declared twice
     */
    validate() {
      if (this.validated) {
        return;
      }
      const budget = newBudget();
      const types = [];
      let max = 0;
      for (const { key, name, props } of this.defs) {
        if (typeof name !== "string") {
          return invalid2(`class type "${key}" must have a string name (its name is ${typeof name})`);
        }
        checkProps(name, props);
        types.push(new TypeInfo(types.length, name, props, budget));
        if (props.length > max) {
          max = props.length;
        }
      }
      this.types = types;
      this.maxProps = max;
      this.validated = true;
    }
    /** classifies an object (not an array): type index, K_PARTIAL - type index, or K_MAP / K_DATE / K_BINARY / K_TOJSON */
    classify(v, json = true) {
      const proto = protoOf(v);
      if (proto === OBJECT_PROTO || proto === null) {
        return this.byShape(v, json);
      }
      let k = proto === this.lastProto ? this.lastKind : this.protoKind(proto);
      if (k < K_SHAPE) {
        k = this.builtin(v, proto, k);
      }
      if (k === K_TOJSON && !json) {
        k = this.ctors.get(proto) ?? K_SHAPE;
      }
      if (k >= 0) {
        const t = this.types[k];
        if (json && t.json) {
          return K_TOJSON;
        }
        const listed = this.fits(t, v);
        if (listed < 0) {
          return this.shapeOf(v, json);
        }
        return listed === t.props.length ? k : K_PARTIAL - k;
      }
      return k === K_SHAPE ? this.shapeOf(v, json) : k;
    }
    /**
     * classifies the result of a toJSON call, which is not asked for toJSON again (rule 2): what classify finds K_TOJSON
     * (the result has a toJSON method too, or it is the object itself, whose toJSON turned out not to be a function: a
     * getter that gave something else, a method removed from the prototype since) gets its declared class or the type
     * of its keys, by rules 3 and 4
     */
    classifyResult(v) {
      return this.classify(v, false);
    }
    /** what an object is without its keys: K_DATE, K_BINARY, K_TOJSON, or K_MAP (a container: map or typed) */
    kindOf(v) {
      const proto = protoOf(v);
      if (proto === OBJECT_PROTO || proto === null) {
        return K_MAP;
      }
      let k = proto === this.lastProto ? this.lastKind : this.protoKind(proto);
      if (k < K_SHAPE) {
        k = this.builtin(v, proto, k);
      }
      if (k >= 0) {
        return this.types[k].json ? K_TOJSON : K_MAP;
      }
      return k === K_DATE || k === K_BINARY || k === K_TOJSON ? k : K_MAP;
    }
    /**
     * what a prototype says about its instances, cached per prototype; the last two are also kept in fields (instances of
     * a few classes interleaved: the WeakMap lookup measured +2% on encoding a tree of 5 classes), so that at most two
     * prototypes stay alive with the codec
     */
    protoKind(proto) {
      let k;
      if (proto === this.prevProto) {
        k = this.prevKind;
      } else {
        const kinds = this.protoKinds ?? (this.protoKinds = /* @__PURE__ */ new WeakMap());
        k = kinds.get(proto);
        if (k === void 0) {
          k = builtinKind(proto);
          if (k === K_SHAPE) {
            k = this.plainKind(proto);
          }
          kinds.set(proto, k);
        }
      }
      this.prevProto = this.lastProto;
      this.prevKind = this.lastKind;
      this.lastProto = proto;
      this.lastKind = k;
      return k;
    }
    /** an object that is not a Date or binary: K_TOJSON, a declared class, or K_SHAPE */
    plainKind(proto) {
      return protoToJSON(proto) ? K_TOJSON : this.ctors.get(proto) ?? K_SHAPE;
    }
    /** the brand check that a K_IS_* or K_FOREIGN prototype asks for */
    builtin(v, proto, k) {
      switch (k) {
        case K_IS_DATE:
          if (isDate(v)) {
            return K_DATE;
          }
          break;
        case K_IS_VIEW:
          if (ArrayBuffer.isView(v)) {
            return K_BINARY;
          }
          break;
        case K_IS_BUFFER:
          if (isArrayBuffer(v)) {
            return K_BINARY;
          }
          break;
        case K_IS_SHARED:
          if (isSharedBuffer(v)) {
            return K_BINARY;
          }
          break;
        default: {
          const b = brandKind(v);
          return b === K_MAP ? this.plainKind(proto) : b;
        }
      }
      return fail("UNSUPPORTED", "Cannot encode value: an object that inherits from Date or a binary type is not one");
    }
    /**
     * a class instance fits its type when all its keys are props (usually in declaration order): the number of its keys,
     * or -1 when it does not fit
     */
    fits(t, v) {
      const props = t.props;
      let i = 0;
      for (const k in v) {
        if (k !== props[i]) {
          return this.subset(t, v);
        }
        i++;
      }
      return i;
    }
    subset(t, v) {
      let n = 0;
      for (const k in v) {
        if (!t.propIndex.has(k)) {
          return -1;
        }
        n++;
      }
      return n;
    }
    /**
     * byShape for an object whose prototype is not Object.prototype or null: partial when its keys miss a prop, which
     * its prototype chain may have (a getter, a method) and property access would read
     */
    shapeOf(v, json) {
      const r = this.byShape(v, json);
      return r >= 0 && countKeys(v) < this.types[r].props.length ? K_PARTIAL - r : r;
    }
    byShape(v, json) {
      if (this.maxProps === 0) {
        return K_MAP;
      }
      const last = this.lastShape;
      if (last !== null) {
        const keys = last.keys;
        let i = 0;
        let same = true;
        for (const k in v) {
          if (k !== keys[i]) {
            same = false;
            break;
          }
          i++;
        }
        if (same && i === keys.length) {
          return this.shapeResult(last, json);
        }
      }
      let node = this.root;
      let depth = 0;
      for (const k in v) {
        let next = node.next === null ? void 0 : node.next.get(k);
        if (next === void 0) {
          if (!this.allProps().has(k) || depth >= this.maxProps) {
            return K_MAP;
          }
          if (this.shapes >= MAX_SHAPES) {
            return this.unshaped(v, json);
          }
          next = new Shape(node.json || k === "toJSON");
          if (node.next === null) {
            node.next = /* @__PURE__ */ new Map();
          }
          node.next.set(k, next);
          this.shapes++;
        }
        node = next;
        depth++;
      }
      if (node.result === K_SHAPE) {
        const keys = forInKeys(v);
        node.result = this.match(keys);
        node.keys = keys;
      }
      this.lastShape = node;
      return this.shapeResult(node, json);
    }
    /** byShape without the trie (it is full): the same result, from the keys */
    unshaped(v, json) {
      const keys = forInKeys(v);
      const all = this.allProps();
      for (let i = 0; i < keys.length; i++) {
        if (!all.has(keys[i])) {
          return K_MAP;
        }
      }
      return json && keys.includes("toJSON") ? K_TOJSON : this.match(keys);
    }
    shapeResult(node, json) {
      return json && node.json ? K_TOJSON : node.result;
    }
    allProps() {
      if (this.props === null) {
        this.props = /* @__PURE__ */ new Set();
        for (const t of this.types) {
          for (const p of t.props) {
            this.props.add(p);
          }
        }
      }
      return this.props;
    }
    /** the first declared type whose props contain all keys; an empty object is a map */
    match(keys) {
      if (keys.length === 0) {
        return K_MAP;
      }
      for (const t of this.types) {
        let all = true;
        for (const k of keys) {
          if (!t.propIndex.has(k)) {
            all = false;
            break;
          }
        }
        if (all) {
          return t.index;
        }
      }
      return K_MAP;
    }
  };

  // src/schema/declarations.ts
  var section = (write) => {
    const w = new Writer(256, false);
    write(w);
    return w.buf.slice(0, w.pos);
  };
  var encodeTypes = (types) => section((w) => {
    w.varint(types.length);
    for (const t of types) {
      w.str(t.name);
      w.varint(t.props.length);
      for (const p of t.props) {
        w.str(p);
      }
    }
  });
  var encodeStrings = (strings) => section((w) => {
    w.varint(strings.length);
    for (const s of strings) {
      w.str(s);
    }
  });
  var fingerprint = (types, strings) => {
    const bytes = section((w) => {
      w.varint(types.length);
      for (const t of types) {
        w.varint(t.props.length);
        for (const p of t.props) {
          w.str(p);
        }
      }
      w.varint(strings.length);
      for (const s of strings) {
        w.str(s);
      }
    });
    let h = 2166136261;
    for (let i = 0; i < bytes.length; i++) {
      h = Math.imul(h ^ bytes[i], 16777619);
    }
    return h >>> 0;
  };

  // src/path.ts
  var SLASH = 47;
  var DASH = 45;
  var MAX_INDEX_DIGITS = 15;
  var notFound = (path) => fail("BAD_PATH", `Cannot encode patch: path not found: ${path}`);
  var resolvePath = (t, types, path, add, out) => {
    if (path.charCodeAt(0) !== SLASH) {
      fail("BAD_PATH", `Cannot encode patch: a path must start with "/": ${path}`);
    }
    let node = t.root;
    let p = 1;
    const tilde = path.indexOf("~") >= 0;
    for (; ; ) {
      let e = path.indexOf("/", p);
      const last = e < 0;
      if (last) {
        e = path.length;
      }
      const kind = t.kind[node];
      let pos;
      if (kind === TYPED_NODE) {
        pos = propOf(types[t.type[node]], path, p, e, tilde);
        if (pos < 0 || last && !add && t.kid(node, pos) === ABSENT) {
          notFound(path);
        }
      } else if (kind === ARRAY_NODE) {
        const size = t.size[node];
        if (last && add && e - p === 1 && path.charCodeAt(p) === DASH) {
          pos = size;
        } else {
          pos = parseIndex(path, p, e);
          if (pos < 0 || pos > size || pos === size && !(last && add)) {
            if (last) {
              fail("BAD_PATH", `Cannot encode patch: array index out of range: ${path}`);
            }
            notFound(path);
          }
        }
      } else {
        const key = tilde ? unescapeKey(path.slice(p, e)) : path.slice(p, e);
        pos = key === void 0 ? -1 : t.slotOf(node, key);
        if (pos < 0) {
          if (!last || !add || key === void 0) {
            notFound(path);
          }
          out.key = key;
        } else if (last && !add && t.kid(node, pos) === ABSENT) {
          notFound(path);
        }
      }
      if (last) {
        out.parent = node;
        out.pos = pos;
        return;
      }
      node = t.kid(node, pos);
      if (node < 0) {
        notFound(path);
      }
      p = e + 1;
    }
  };
  var propOf = (type, path, p, e, tilde) => {
    const props = type.props;
    if (tilde || props.length > SCAN_PROPS) {
      const seg = tilde ? unescapeKey(path.slice(p, e)) : path.slice(p, e);
      const i = seg === void 0 ? void 0 : type.propIndex.get(seg);
      return i === void 0 ? -1 : i;
    }
    const len = e - p;
    for (let i = 0; i < props.length; i++) {
      const q2 = props[i];
      if (q2.length === len && path.startsWith(q2, p)) {
        return i;
      }
    }
    return -1;
  };
  var parseIndex = (path, p, e) => {
    const n = e - p;
    if (n === 0 || n > MAX_INDEX_DIGITS) {
      return -1;
    }
    let c = path.charCodeAt(p) - 48;
    if (c < 0 || c > 9 || c === 0 && n > 1) {
      return -1;
    }
    let v = c;
    for (let i = p + 1; i < e; i++) {
      c = path.charCodeAt(i) - 48;
      if (c < 0 || c > 9) {
        return -1;
      }
      v = v * 10 + c;
    }
    return v;
  };

  // src/codec/reader.ts
  var scratch = new Uint16Array(64);
  var REPLACEMENT = 65533;
  var EMPTY2 = new Uint8Array(0);
  var Reader = class {
    constructor() {
      this.buf = EMPTY2;
      this.pos = 0;
      this.end = 0;
      this.pool = "";
      this.poolPos = 0;
      this.what = "value";
    }
    /** throws MALFORMED, naming what is decoded and where */
    malformed() {
      return malformed(this.what, this.pos);
    }
    init(buf, pos, end) {
      this.buf = buf;
      this.pos = pos;
      this.end = end;
      this.pool = "";
      this.poolPos = 0;
    }
    /** drops the reference to the last input (the caller's buffer is not kept alive by the decoder) */
    release() {
      this.buf = EMPTY2;
      this.pos = 0;
      this.end = 0;
    }
    u8() {
      if (this.pos >= this.end) {
        this.malformed();
      }
      return this.buf[this.pos++];
    }
    /** canonical (no trailing zero group) unsigned LEB128 below 2^53: at most 8 bytes, the 8th below 0x10 */
    varint() {
      const b = this.buf;
      let p = this.pos;
      if (p < this.end) {
        const x = b[p];
        if (x < 128) {
          this.pos = p + 1;
          return x;
        }
      }
      let r = 0;
      let mul = 1;
      for (let i = 0; i < 8 && p < this.end; i++) {
        const x = b[p++];
        r += (x & 127) * mul;
        if (x < 128) {
          if (x === 0 || i === 7 && x > 15) {
            break;
          }
          this.pos = p;
          return r;
        }
        mul *= 128;
      }
      return this.malformed();
    }
    /** checks that n more bytes exist */
    need(n) {
      if (n > this.end - this.pos) {
        this.malformed();
      }
    }
    float32() {
      this.need(4);
      const b = this.buf;
      const p = this.pos;
      fb[B0] = b[p];
      fb[B1] = b[p + 1];
      fb[B2] = b[p + 2];
      fb[B3] = b[p + 3];
      this.pos = p + 4;
      return f32[0];
    }
    float64() {
      this.need(8);
      const b = this.buf;
      const p = this.pos;
      fb[A0] = b[p];
      fb[A1] = b[p + 1];
      fb[A2] = b[p + 2];
      fb[A3] = b[p + 3];
      fb[A4] = b[p + 4];
      fb[A5] = b[p + 5];
      fb[A6] = b[p + 6];
      fb[A7] = b[p + 7];
      this.pos = p + 8;
      return f64[0];
    }
    /** a binary value: a copy, so that it never shares memory with the input */
    binary() {
      const n = this.varint();
      this.need(n);
      const p = this.pos;
      let out;
      try {
        out = new Uint8Array(n);
      } catch {
        return fail("LIMIT", `Cannot decode ${this.what}: a binary value of ${n} bytes is more than this engine can allocate`);
      }
      out.set(this.buf.subarray(p, p + n));
      this.pos = p + n;
      return out;
    }
    /** inline string of n UTF-16 units (fixstr) */
    units(n) {
      const b = this.buf;
      const p = this.pos;
      if (n > this.end - p) {
        this.malformed();
      }
      if (asciiScan(b, p, n) === n) {
        this.pos = p + n;
        return n > SHORT_DECODE ? decodeUtf8(b, p, p + n) : asciiRead(b, p, n);
      }
      return this.utf8(n, this.end);
    }
    /** inline string of n UTF-8 bytes */
    bytesStr(n) {
      const p = this.pos;
      if (n > this.end - p) {
        this.malformed();
      }
      if (n > SHORT_DECODE) {
        this.pos = p + n;
        return decodeUtf8(this.buf, p, p + n);
      }
      if (asciiScan(this.buf, p, n) === n) {
        this.pos = p + n;
        return asciiRead(this.buf, p, n);
      }
      return this.utf8(Infinity, p + n);
    }
    /**
     * Decodes UTF-8 up to `maxUnits` UTF-16 units or up to byte `end` (short strings only), with the WHATWG
     * decoder's error handling, so it gives exactly what TextDecoder gives for the same bytes: an invalid or
     * truncated sequence becomes one U+FFFD per maximal subpart.
     */
    utf8(maxUnits, end) {
      const b = this.buf;
      let p = this.pos;
      let k = 0;
      while (p < end && k < maxUnits) {
        const c = b[p++];
        if (c < 128) {
          scratch[k++] = c;
          continue;
        }
        let need;
        let cp;
        let lo = 128;
        let hi = 191;
        if (c >= 194 && c <= 223) {
          need = 1;
          cp = c & 31;
        } else if (c >= 224 && c <= 239) {
          need = 2;
          cp = c & 15;
          if (c === 224) {
            lo = 160;
          } else if (c === 237) {
            hi = 159;
          }
        } else if (c >= 240 && c <= 244) {
          need = 3;
          cp = c & 7;
          if (c === 240) {
            lo = 144;
          } else if (c === 244) {
            hi = 143;
          }
        } else {
          scratch[k++] = REPLACEMENT;
          continue;
        }
        for (; need > 0; need--) {
          const d = p < end ? b[p] : 0;
          if (d < lo || d > hi) {
            break;
          }
          p++;
          cp = cp << 6 | d & 63;
          lo = 128;
          hi = 191;
        }
        if (need > 0) {
          scratch[k++] = REPLACEMENT;
        } else if (cp >= 65536) {
          scratch[k++] = 55296 + (cp - 65536 >> 10);
          scratch[k++] = 56320 + (cp & 1023);
        } else {
          scratch[k++] = cp;
        }
      }
      if (maxUnits !== Infinity && k !== maxUnits) {
        this.malformed();
      }
      this.pos = p;
      return String.fromCharCode.apply(null, scratch.subarray(0, k));
    }
    /** pooled string of n UTF-16 units */
    pooled(n) {
      const p = this.poolPos;
      if (p + n > this.pool.length) {
        this.malformed();
      }
      this.poolPos = p + n;
      return this.pool.slice(p, p + n);
    }
  };

  // src/snapshot/writer.ts
  var writeIdRuns = (w, runs, n) => {
    w.varint(n);
    let prev = 0;
    for (let i = 0; i < n; i++) {
      const d = runs[2 * i] - prev;
      w.varint(d >= 0 ? 2 * d : -2 * d - 1);
      w.varint(runs[2 * i + 1]);
      prev = runs[2 * i] + runs[2 * i + 1];
    }
  };
  var readIdRuns = (r) => {
    const n = r.varint();
    r.need(n * 2);
    const runs = new Int32Array(2 * n);
    let prev = 0;
    for (let i = 0; i < n; i++) {
      const z = r.varint();
      const start = prev + (z & 1 ? -(z + 1) / 2 : z / 2);
      const len = r.varint();
      if (start < 0 || len === 0 || start + len > NODE_ID_LIMIT) {
        r.malformed();
      }
      runs[2 * i] = start;
      runs[2 * i + 1] = len;
      prev = start + len;
    }
    return runs;
  };
  var writeKeySection = (w, keys) => {
    const runs = [];
    for (let id = 0; id < keys.nextId; id++) {
      if (keys.refs[id] <= 0) {
        continue;
      }
      const n = runs.length;
      if (n && runs[n - 2] + runs[n - 1] === id) {
        runs[n - 1]++;
      } else {
        runs.push(id, 1);
      }
    }
    w.varint(keys.count);
    w.varint(runs.length / 2);
    let end = 0;
    for (let i = 0; i < runs.length; i += 2) {
      w.varint(runs[i] - end);
      w.varint(runs[i + 1]);
      end = runs[i] + runs[i + 1];
    }
    for (let id = 0; id < keys.nextId; id++) {
      if (keys.refs[id] > 0) {
        w.str(keys.str[id]);
      }
    }
    return end;
  };
  var assembleSnapshot = (s) => {
    const flags = s.flags;
    const h = new Writer(64, false);
    h.u8(SNAPSHOT);
    h.varint(flags);
    if (flags & (F_IDS | F_POOL)) {
      h.varint(s.body.pos);
    }
    if (s.trailer !== null && flags & F_POOL) {
      h.varint(s.trailer.pos);
    }
    if (flags & F_FINGERPRINT) {
      h.ensure(4);
      const f = s.fingerprint;
      h.buf[h.pos++] = f & 255;
      h.buf[h.pos++] = f >>> 8 & 255;
      h.buf[h.pos++] = f >>> 16 & 255;
      h.buf[h.pos++] = f >>> 24;
    }
    if (flags & F_EPOCH) {
      h.varint(s.epoch);
    }
    if (s.typeBytes !== null) {
      h.bytes(s.typeBytes);
    }
    if (s.stringBytes !== null) {
      h.bytes(s.stringBytes);
    }
    if (flags & F_MAXKEYS) {
      h.varint(s.maxKeys);
    }
    const out = allocBytes(h.pos + (s.keys?.pos ?? 0) + s.body.pos + (s.trailer?.pos ?? 0) + s.pool.pos);
    let p = 0;
    for (const w of [h, s.keys, s.body, s.trailer, s.pool]) {
      if (w !== null) {
        out.set(w.buf.subarray(0, w.pos), p);
        p += w.pos;
      }
    }
    return out;
  };

  // src/encoder.ts
  var randomByte = () => typeof crypto === "object" && typeof crypto.getRandomValues === "function" ? crypto.getRandomValues(new Uint8Array(1))[0] : Math.floor(Math.random() * 256);
  var epochSource = randomByte;
  var TOJSON_KEY = 1;
  var keyCount = (v) => {
    let n = 0;
    let json = 0;
    for (const k in v) {
      if (k === "toJSON") {
        json = TOJSON_KEY;
      }
      n++;
    }
    return n * 2 + json;
  };
  var countOf = (packed) => packed >> 1;
  var keysInOrder = (v, props) => {
    let i = 0;
    for (const k in v) {
      if (k !== props[i]) {
        return -1;
      }
      i++;
    }
    return i;
  };
  var isBatch = (patch) => Array.isArray(patch);
  var changedWhileEncoding = () => fail("UNSUPPORTED", "Cannot encode value: an object changed while it was encoded (a getter or toJSON with side effects)");
  var tooLarge = (n, max) => fail("LIMIT", `Cannot encode value: array of ${n} items exceeds maxArrayLength ${max}`);
  var badKey = (key) => fail("UNSUPPORTED", `Cannot encode value: map key ${JSON.stringify(key)} has a lone surrogate`);
  var poolTooLong = (pooled, more) => fail("LIMIT", `Cannot encode snapshot: its strings and map keys total ${pooled + more} UTF-16 units, more than this engine's longest string`);
  var bigintUnsupported = () => fail("UNSUPPORTED", "Cannot encode value: bigint is not supported");
  var jsonOf = (v) => {
    const method = toJSONMethod(v);
    return method === void 0 ? v : Reflect.apply(method, v, []);
  };
  var valueAt = (v, key) => v[key];
  var binaryBytes = (v) => {
    try {
      return ArrayBuffer.isView(v) ? viewBytes(v) : new Uint8Array(v);
    } catch {
      return fail("UNSUPPORTED", "Cannot encode value: a binary value whose buffer is detached or that is out of its buffer's bounds");
    }
  };
  var dropped = (x) => x === void 0 || typeof x === "function" || typeof x === "symbol";
  var plainProto = (v) => {
    const proto = protoOf(v);
    return proto === Object.prototype || proto === null;
  };
  var PatchEncoder = class {
    constructor(options, registry) {
      const o = optionsObject(options, ENCODER_OPTIONS);
      this.registry = registry ?? TypeRegistry.from(o["types"]);
      this.registry.validate();
      this.types = this.registry.types;
      this.maxKeys = countOption("maxKeys", o["maxKeys"], DEFAULT_MAX_KEYS);
      this.maxArrayLength = countOption("maxArrayLength", o["maxArrayLength"], DEFAULT_MAX_ARRAY_LENGTH);
      this.keys = new ServerKeyTable(this.maxKeys);
      this.nodes = new NodeTable(this.keys, true);
      this.body = new Writer(1024, false);
      this.poolBytes = new Writer(1024, false);
      const strings = stringsOption(o["strings"]);
      this.strings = strings;
      this.declared = strings.length ? new Map(strings.map((s, i) => [s, i])) : null;
      this.declaredMax = strings.reduce((m, s) => Math.max(m, s.length), 0);
      this.codegen = codegenOption(o["codegen"]);
      this.sessionCheck = boolOption("sessionCheck", o["sessionCheck"]);
      this.typeBytes = null;
      this.stringBytes = null;
      this.fingerprint = -1;
      this.toPool = false;
      this.hasState = false;
      this.poisoned = false;
      this.active = false;
      this.values = 0;
      this.refKeys = false;
      this.epoch = epochSource();
      this.lastParent = -1;
      this.depth = 0;
      this.resolved = { parent: -1, pos: -1, key: "" };
      this.runs = new Int32Array(16);
      this.nRuns = 0;
      this.runEnd = -1;
      this.pool = "";
    }
    get stats() {
      return { nodes: this.nodes.live, freeIds: this.nodes.heap.n, keys: this.keys.count, types: this.types.length };
    }
    // ------------------------------------------------------------------ public API
    /** starts a new session: rebuilds the schema from `state` and returns its snapshot (clears poisoning) */
    reset(state, options) {
      this.enter("reset", false);
      try {
        const withTypes = snapshotTypes(options);
        this.poisoned = true;
        this.nodes.clear();
        this.hasState = true;
        this.epoch++;
        if ((this.epoch & EPOCH_MASK) === SNAPSHOT) {
          this.epoch++;
        }
        this.body.reset(MAX_RETAINED_WRITER);
        this.toPool = true;
        this.create(this.body, state, -1, 0);
        this.toPool = false;
        const snapshot = this.assemble(withTypes, true, true);
        this.poisoned = false;
        return snapshot;
      } finally {
        this.pool = "";
        this.toPool = false;
        this.active = false;
      }
    }
    /**
     * Snapshot for a joining client. The first call behaves like `reset`; afterwards it is read-only and throws
     * if `state` diverged from the schema. The same state gives identical bytes.
     */
    snapshot(state, options) {
      if (!this.hasState) {
        return this.reset(state, options);
      }
      this.enter("encode snapshot", true);
      try {
        const withTypes = snapshotTypes(options);
        this.body.reset(MAX_RETAINED_WRITER);
        this.toPool = true;
        this.nRuns = 0;
        this.runEnd = -1;
        this.verify(this.body, state, this.nodes.root, -1, 0);
        this.flushRun();
        this.toPool = false;
        const trivial = this.nRuns === 0 || this.nRuns === 1 && this.runs[0] === 0;
        return this.assemble(withTypes, trivial, false);
      } finally {
        this.pool = "";
        this.toPool = false;
        this.active = false;
      }
    }
    /**
     * Resolve a typed scalar slot once. The handle follows this object if an array
     * ancestor shifts. Removing the object or resetting the encoder invalidates it.
     * Dynamic map slots and container-valued fields use ordinary JSON Patch.
     */
    prepareField(path) {
      this.checkPreparation();
      if (typeof path !== "string") {
        fail("BAD_PATH", "Cannot prepare a field: path must be a string");
      }
      const t = this.nodes;
      if (t.root < 0) {
        fail("BAD_PATH", "Cannot prepare a field on a scalar root");
      }
      const r = this.resolved;
      resolvePath(t, this.types, path, false, r);
      if (t.kind[r.parent] !== TYPED_NODE || t.kid(r.parent, r.pos) !== -1) {
        return void 0;
      }
      return this.registerPreparedField(this.addressOf(r.parent), r.pos);
    }
    /** Resolve the parent once when preparing several fields on the same typed object. */
    prepareObject(path) {
      this.checkPreparation();
      if (typeof path !== "string") {
        fail("BAD_PATH", "Cannot prepare an object: path must be a string");
      }
      const t = this.nodes;
      if (t.root < 0) {
        return void 0;
      }
      let parent = t.root;
      if (path !== "") {
        const r = this.resolved;
        resolvePath(t, this.types, path, false, r);
        parent = t.kid(r.parent, r.pos);
      }
      if (parent < 0 || t.kind[parent] !== TYPED_NODE) {
        return void 0;
      }
      const object = {};
      const handles = this.objectHandles ?? (this.objectHandles = /* @__PURE__ */ new WeakMap());
      handles.set(object, this.addressOf(parent));
      return object;
    }
    /** Prepare a present scalar by unescaped field name without traversing its parent path again. */
    prepareObjectField(object, key) {
      this.checkPreparation();
      const address = this.objectHandles?.get(object);
      const t = this.nodes;
      if (!address || t.identities?.[address.parent] !== address.identity) {
        fail("BAD_PATH", "Cannot prepare a field: stale or foreign object");
      }
      const pos = this.types[t.type[address.parent]].propIndex.get(key);
      if (pos === void 0 || t.kid(address.parent, pos) !== -1) {
        return void 0;
      }
      return this.registerPreparedField(address, pos);
    }
    checkPreparation() {
      if (this.active || this.values > 0) {
        this.enter("prepare field", true);
      }
      if (!this.hasState || this.poisoned) {
        fail("POISONED", "Cannot prepare a field without a healthy session");
      }
    }
    addressOf(parent) {
      var _a;
      const identities = (_a = this.nodes).identities ?? (_a.identities = []);
      return { identity: identities[parent] ?? (identities[parent] = {}), parent };
    }
    registerPreparedField(address, pos) {
      const field = {};
      const handles = this.handles ?? (this.handles = /* @__PURE__ */ new WeakMap());
      handles.set(field, { identity: address.identity, parent: address.parent, pos });
      return field;
    }
    /** Encode ordinary patches and handle-based scalar replacements in input order. */
    encodePrepared(patches) {
      this.enter("encode prepared patch", true);
      const w = acquireWriter();
      try {
        if (!this.hasState) {
          fail("POISONED", "Cannot encode patch: no session (call reset(state) first)");
        }
        this.lastParent = -1;
        if (this.sessionCheck) {
          w.u8(this.epoch & EPOCH_MASK);
        }
        for (let i = 0; i < patches.length; i++) {
          const patch = patches[i];
          if (typeof patch === "object" && patch !== null && "field" in patch) {
            this.replacePrepared(w, patch);
          } else {
            this.op(w, patch);
          }
        }
        const out = w.finish();
        this.poisoned = false;
        return out;
      } finally {
        releaseWriter();
        this.active = false;
      }
    }
    replacePrepared(w, patch) {
      const field = this.handles?.get(patch.field);
      const t = this.nodes;
      if (!field || t.identities?.[field.parent] !== field.identity || t.kid(field.parent, field.pos) !== -1) {
        fail("BAD_PATH", "Cannot encode prepared patch: stale, foreign or non-scalar field");
      }
      const { parent, pos } = field;
      const value = patch.value;
      const kind = typeof value;
      if (value !== null && kind !== "number" && kind !== "string" && kind !== "boolean") {
        fail("UNSUPPORTED", "Prepared replacements require a defined scalar");
      }
      this.writePatchHeader(w, OP_REPLACE, parent, pos);
      this.poisoned = true;
      if (typeof value === "number") {
        w.num(value);
      } else if (typeof value === "string") {
        this.string(w, value);
      } else {
        w.u8(value === null ? NULL : value ? TRUE : FALSE);
      }
    }
    /** encodes one patch or a batch into one message and applies it to the schema */
    encode(patch) {
      this.enter("encode patch", true);
      const w = acquireWriter();
      try {
        if (!this.hasState) {
          fail("POISONED", "Cannot encode patch: no session (call reset(state) first)");
        }
        this.lastParent = -1;
        if (this.sessionCheck) {
          w.u8(this.epoch & EPOCH_MASK);
        }
        if (isBatch(patch)) {
          for (let i = 0; i < patch.length; i++) {
            this.op(w, patch[i]);
          }
        } else {
          this.op(w, patch);
        }
        const out = w.finish();
        this.poisoned = false;
        return out;
      } finally {
        releaseWriter();
        this.active = false;
      }
    }
    /**
     * Encodes a value without changing the schema (detached). The value is self-contained: declared types and
     * strings apply, map keys are written as literals (never as references into the session key table), so any
     * decoder with the same declared types and strings decodes it, at any point of the session or without one.
     */
    encodeValue(value) {
      const toPool = this.toPool;
      const refKeys = this.refKeys;
      const depth = this.depth;
      const w = acquireWriter();
      this.values++;
      try {
        this.toPool = false;
        this.refKeys = false;
        this.depth = 0;
        this.detached(w, value);
        return w.finish();
      } finally {
        this.values--;
        releaseWriter();
        this.toPool = toPool;
        this.refKeys = refKeys;
        this.depth = depth;
      }
    }
    enter(what, healthy) {
      if (this.active || this.values > 0) {
        fail("REENTRANT", `Cannot ${what}: reset, snapshot, encode or encodeValue of this encoder is running (called from code that runs during encoding: a toJSON, a getter or a Proxy trap)`);
      }
      if (healthy && this.poisoned) {
        fail("POISONED", `Cannot ${what}: an earlier error left the schema half-updated (call reset(state))`);
      }
      this.active = true;
    }
    // ------------------------------------------------------------------ patches
    writePatchHeader(w, code, parent, pos) {
      const idx = pos < INDEX_ESCAPE ? pos : INDEX_ESCAPE;
      w.ensure(11);
      if (parent === this.lastParent) {
        w.buf[w.pos++] = code << OP_SHIFT | SAME_PARENT | idx;
      } else {
        w.buf[w.pos++] = code << OP_SHIFT | idx;
        w.varint(parent);
        this.lastParent = parent;
      }
      if (idx === INDEX_ESCAPE) {
        w.varint(pos - INDEX_ESCAPE);
      }
    }
    op(w, patch) {
      if (this.nodes.root < 0) {
        fail("BAD_PATH", "Cannot encode patch: the state is not an object or array");
      }
      if (typeof patch !== "object" || patch === null) {
        fail("UNSUPPORTED", "Cannot encode patch: a patch must be an object");
      }
      const op = patch.op;
      const base = op === "replace" ? OP_REPLACE : op === "add" ? OP_ADD : op === "remove" ? OP_REMOVE : fail("UNSUPPORTED", `Cannot encode patch: unsupported op ${JSON.stringify(op)} (add, replace and remove are supported)`);
      const path = patch.path;
      if (typeof path !== "string") {
        fail("BAD_PATH", "Cannot encode patch: path must be a string");
      }
      if (path === "") {
        fail("BAD_PATH", "Cannot encode patch: the root cannot be replaced by a patch (call reset(state))");
      }
      const t = this.nodes;
      const r = this.resolved;
      resolvePath(t, this.types, path, base === OP_ADD, r);
      const parent = r.parent;
      const pos = r.pos;
      if (pos < 0 && !wellFormed(r.key)) {
        badKey(r.key);
      }
      const kind = t.kind[parent];
      if (kind === ARRAY_NODE && base === OP_ADD && t.size[parent] >= this.maxArrayLength) {
        tooLarge(t.size[parent] + 1, this.maxArrayLength);
      }
      const oldValue = base === OP_ADD ? void 0 : patch.oldValue;
      const value = base === OP_REMOVE ? void 0 : patch.value;
      const withOld = oldValue !== void 0;
      const code = pos < 0 ? OP_ADD_KEY : withOld ? base + OP_OLD_OFFSET : base;
      this.writePatchHeader(w, code, parent, pos < 0 ? 0 : pos);
      this.poisoned = true;
      if (pos < 0) {
        const key = r.key;
        const keyId = this.patchKey(w, key);
        this.create(w, value, parent, t.mapAppend(parent, key, keyId));
        return;
      }
      if (base === OP_REMOVE) {
        t.clearKid(parent, pos);
        if (kind === ARRAY_NODE) {
          t.arrayRemove(parent, pos);
        } else if (kind === MAP_NODE) {
          t.mapRemove(parent, pos);
        } else {
          t.setKid(parent, pos, ABSENT);
        }
      } else {
        if (kind === ARRAY_NODE && base === OP_ADD) {
          t.arrayInsert(parent, pos);
        } else {
          t.clearKid(parent, pos);
        }
        this.create(w, value, parent, pos);
      }
      if (withOld) {
        this.oldValue(w, oldValue);
      }
    }
    /** an oldValue: detached, but its map keys may be key-table references (only while it is written) */
    oldValue(w, v) {
      this.depth = 0;
      this.refKeys = true;
      try {
        this.detached(w, v);
      } finally {
        this.refKeys = false;
      }
    }
    // ------------------------------------------------------------------ values: shared pieces
    /** @internal a string value */
    string(w, s) {
      if (this.declared !== null && s.length <= this.declaredMax) {
        const i = this.declared.get(s);
        if (i !== void 0) {
          w.u8(DECLARED);
          w.varint(i);
          return;
        }
      }
      if (this.toPool) {
        w.strTag(s.length);
        const last = s.charCodeAt(s.length - 1);
        try {
          this.pool += last >= 55296 && last < 56320 ? s.slice(0, -1) + "\uFFFD" : s;
        } catch {
          poolTooLong(this.pool.length, s.length);
        }
      } else {
        w.str(s);
      }
    }
    /** a primitive value (anything but a non-null object); functions and symbols are undefined */
    prim(w, v) {
      switch (typeof v) {
        case "string":
          this.string(w, v);
          return;
        case "number":
          w.num(v);
          return;
        case "boolean":
          w.u8(v ? TRUE : FALSE);
          return;
        case "bigint":
          return bigintUnsupported();
        default:
          w.u8(v === null ? NULL : UNDEF);
      }
    }
    /** @internal a typed prop that is not a string, number or non-null object: undefined-like values mark it absent */
    propPrim(w, v, id, pos) {
      switch (typeof v) {
        case "boolean":
          w.u8(v ? TRUE : FALSE);
          return;
        case "object":
          w.u8(NULL);
          return;
        case "bigint":
          return bigintUnsupported();
        default:
          w.u8(UNDEF);
          this.nodes.setKid(id, pos, ABSENT);
      }
    }
    /** literal key: its token, then the bytes (inline: UTF-8 bytes; pooled: UTF-16 units, the token counts units) */
    literalKey(w, key) {
      const n = key.length;
      if (this.toPool) {
        w.varint(literalToken(n));
        try {
          this.pool += key;
        } catch {
          poolTooLong(this.pool.length, n);
        }
      } else {
        w.varint(literalToken(utf8Length(key)));
        w.utf8(key, n);
      }
    }
    /** key of a new slot in a patch value: a table ref if the key is there, else a literal that may enter it */
    patchKey(w, key) {
      const keys = this.keys;
      const id = keys.idOf.get(key);
      if (id !== void 0) {
        keys.refs[id]++;
        w.varint(refToken(id));
        return id;
      }
      if (!wellFormed(key)) {
        badKey(key);
      }
      this.literalKey(w, key);
      return keys.accepts(key) ? keys.add(key) : -1;
    }
    // ------------------------------------------------------------------ create mode (reset, patch values)
    /** @internal writes a value and creates its nodes (pre-order, lowest-free ids) under parent/pos (-1 = root) */
    create(w, v, parent, pos) {
      if (typeof v !== "object" || v === null) {
        if (v !== void 0 && typeof v !== "function" && typeof v !== "symbol") {
          this.prim(w, v);
        } else {
          w.u8(UNDEF);
          if (parent >= 0 && this.nodes.kind[parent] !== ARRAY_NODE) {
            this.nodes.setKid(parent, pos, ABSENT);
          }
        }
        return;
      }
      if (Array.isArray(v)) {
        this.createArray(w, v, parent, pos);
        return;
      }
      const r = this.registry.classify(v);
      if (r >= 0) {
        this.createTyped(w, this.types[r], v, parent, pos);
        return;
      }
      switch (r) {
        case K_MAP:
          this.createMap(w, v, parent, pos, true);
          return;
        case K_TOJSON:
          this.createJSON(w, jsonOf(v), parent, pos);
          return;
        default:
          if (r <= K_PARTIAL) {
            this.createPartial(w, this.types[K_PARTIAL - r], v, parent, pos);
          } else {
            this.leaf(w, v, r);
          }
      }
    }
    /** the result of a toJSON call: classified without calling toJSON again */
    createJSON(w, v, parent, pos) {
      if (typeof v !== "object" || v === null || Array.isArray(v)) {
        this.create(w, v, parent, pos);
        return;
      }
      const r = this.registry.classifyResult(v);
      if (r >= 0) {
        this.createTyped(w, this.types[r], v, parent, pos);
      } else if (r === K_MAP) {
        this.createMap(w, v, parent, pos, false);
      } else if (r <= K_PARTIAL) {
        this.createPartial(w, this.types[K_PARTIAL - r], v, parent, pos);
      } else {
        this.leaf(w, v, r);
      }
    }
    leaf(w, v, kind) {
      if (kind === K_DATE) {
        w.date(v);
        return;
      }
      w.binary(binaryBytes(v));
    }
    /** @internal allocates a typed node and writes its header */
    typedNode(w, ti, props, parent, pos) {
      const t = this.nodes;
      const id = t.nextFree();
      t.init(id, TYPED_NODE, ti, props, parent, pos);
      w.typed(ti);
      return id;
    }
    createTyped(w, type, v, parent, pos) {
      if (this.codegen) {
        const f = type.create;
        if (f !== null) {
          f(this, w, v, parent, pos);
          return;
        }
        if (++type.uses >= COMPILE_AFTER && !type.interpreted) {
          type.create = compileCreate(type);
        }
      }
      const id = this.typedNode(w, type.index, type.props.length, parent, pos);
      const props = type.props;
      for (let i = 0; i < props.length; i++) {
        this.create(w, readProp(v, props[i]), id, i);
      }
    }
    /** a typed object (K_PARTIAL) whose props are read only when for…in lists them */
    createPartial(w, type, v, parent, pos) {
      const id = this.typedNode(w, type.index, type.props.length, parent, pos);
      const props = type.props;
      const listed = listedProps(type, v);
      for (let i = 0; i < props.length; i++) {
        this.create(w, listed[i] ? valueAt(v, props[i]) : void 0, id, i);
      }
    }
    createArray(w, v, parent, pos) {
      const n = v.length;
      if (n > this.maxArrayLength) {
        tooLarge(n, this.maxArrayLength);
      }
      const t = this.nodes;
      const id = t.nextFree();
      t.init(id, ARRAY_NODE, 0, n, parent, pos);
      w.header(FIXARRAY, ARRAY, n);
      for (let i = 0; i < n; i++) {
        this.create(w, v[i], id, i);
      }
    }
    /** `json`: an own toJSON method is called (false for the result of a toJSON call) */
    createMap(w, v, parent, pos, json) {
      const c = keyCount(v);
      if (c & TOJSON_KEY && json) {
        const method = toJSONMethod(v);
        if (method !== void 0) {
          this.createJSON(w, Reflect.apply(method, v, []), parent, pos);
          return;
        }
      }
      const n = countOf(c);
      const t = this.nodes;
      const id = t.nextFree();
      t.init(id, MAP_NODE, 0, 0, parent, pos);
      w.header(FIXMAP, MAP, n);
      let written = 0;
      for (const k in v) {
        this.create(w, valueAt(v, k), id, t.mapAppend(id, k, this.patchKey(w, k)));
        written++;
      }
      if (written !== n) {
        changedWhileEncoding();
      }
    }
    // ------------------------------------------------------------------ verify mode (snapshot of an existing schema)
    /** @internal writes a value against its existing node `id` (-1: none, ABSENT: absent prop); never changes the schema */
    verify(w, v, id, parent, pos) {
      if (typeof v !== "object" || v === null) {
        this.verifyPrim(w, v, id, parent, pos);
        return;
      }
      if (Array.isArray(v)) {
        this.verifyArray(w, v, id, parent, pos);
        return;
      }
      const k = this.registry.kindOf(v);
      if (k === K_TOJSON) {
        this.verifyJSON(w, jsonOf(v), id, parent, pos);
        return;
      }
      if (k !== K_MAP) {
        if (id !== -1) {
          this.mismatch(parent, pos);
        }
        this.leaf(w, v, k);
        return;
      }
      this.verifyContainer(w, v, id, parent, pos, true);
    }
    /**
     * @internal a value that is not an object, against the kid at its position: a defined value must have no node
     * and not be an absent prop; an undefined-like value in a typed node must be an absent prop
     */
    verifyPrim(w, v, id, parent, pos) {
      switch (typeof v) {
        case "number":
          if (id !== -1) {
            this.mismatch(parent, pos);
          }
          w.num(v);
          return;
        case "string":
          if (id !== -1) {
            this.mismatch(parent, pos);
          }
          this.string(w, v);
          return;
        case "boolean":
          if (id !== -1) {
            this.mismatch(parent, pos);
          }
          w.u8(v ? TRUE : FALSE);
          return;
        case "object":
          if (id !== -1) {
            this.mismatch(parent, pos);
          }
          w.u8(NULL);
          return;
        case "bigint":
          return bigintUnsupported();
        default:
          if (id >= 0 || id === -1 && parent >= 0 && this.nodes.kind[parent] !== ARRAY_NODE) {
            this.mismatch(parent, pos);
          }
          w.u8(UNDEF);
      }
    }
    /**
     * the result of a toJSON call: verified without calling toJSON again (an object that kindOf finds K_TOJSON is a
     * container, which its node says to be typed or a map)
     */
    verifyJSON(w, v, id, parent, pos) {
      if (typeof v !== "object" || v === null || Array.isArray(v)) {
        this.verify(w, v, id, parent, pos);
        return;
      }
      const k = this.registry.kindOf(v);
      if (k === K_DATE || k === K_BINARY) {
        if (id !== -1) {
          this.mismatch(parent, pos);
        }
        this.leaf(w, v, k);
        return;
      }
      this.verifyContainer(w, v, id, parent, pos, false);
    }
    verifyArray(w, v, id, parent, pos) {
      const t = this.nodes;
      if (id < 0 || t.kind[id] !== ARRAY_NODE) {
        this.mismatch(parent, pos);
      }
      const n = v.length;
      if (n !== t.size[id]) {
        fail("OUT_OF_SYNC", `Cannot encode snapshot: array length differs from the schema on path ${this.pathTo(parent, pos)} (pass the state the encoded patches produced)`);
      }
      this.run(id);
      w.header(FIXARRAY, ARRAY, n);
      const kids = t.kids[id];
      for (let i = 0; i < n; i++) {
        this.verify(w, v[i], kids === null ? -1 : kids[i], id, i);
      }
    }
    /**
     * an object (map or typed) against node `id`; `json`: a toJSON method that for…in lists is called (false for the
     * result of a toJSON call)
     */
    verifyContainer(w, v, id, parent, pos, json) {
      const t = this.nodes;
      if (id >= 0 && t.kind[id] === TYPED_NODE) {
        const type = this.types[t.type[id]];
        if (!type.json && keysInOrder(v, type.props) === type.props.length) {
          this.run(id);
          this.verifyProps(w, type, v, id);
        } else {
          this.verifyTypedObject(w, type, v, id, parent, pos, json);
        }
        return;
      }
      const keys = /* @__PURE__ */ new Set();
      for (const key in v) {
        keys.add(key);
      }
      if (json && keys.has("toJSON")) {
        const method = toJSONMethod(v);
        if (method !== void 0) {
          this.verifyJSON(w, Reflect.apply(method, v, []), id, parent, pos);
          return;
        }
      }
      if (id < 0 || t.kind[id] !== MAP_NODE) {
        this.mismatch(parent, pos);
      }
      this.verifyMap(w, v, id, keys);
    }
    /** a typed object's props by property access, by generated code once the type is used enough */
    verifyProps(w, type, v, id) {
      const f = this.codegen ? type.verify : null;
      if (f !== null) {
        f(this, w, v, id, this.nodes.kids[id]);
      } else {
        if (this.codegen && ++type.uses >= COMPILE_AFTER && !type.interpreted) {
          type.verify = compileVerify(type);
        }
        this.verifyTyped(w, type, v, id, null);
      }
    }
    /**
     * an object against a typed node whose keys are not its props in declaration order: some are missing,
     * in another order, outside the type or "toJSON"
     */
    verifyTypedObject(w, type, v, id, parent, pos, json) {
      let n = 0;
      let extra = false;
      let toJSON = false;
      for (const k in v) {
        n++;
        if (k === "toJSON") {
          toJSON = true;
        }
        if (!type.propIndex.has(k)) {
          extra = true;
        }
      }
      if (json && toJSON) {
        const method = toJSONMethod(v);
        if (method !== void 0) {
          this.verifyJSON(w, Reflect.apply(method, v, []), id, parent, pos);
          return;
        }
      }
      this.run(id);
      if (n === type.props.length && !extra || plainProto(v)) {
        this.verifyProps(w, type, v, id);
      } else {
        this.verifyTyped(w, type, v, id, listedProps(type, v));
      }
      if (extra) {
        this.extraProps(type, v);
      }
    }
    /** `listed`: only the props that for…in lists are read (null: every prop, by property access) */
    verifyTyped(w, type, v, id, listed) {
      w.typed(type.index);
      const props = type.props;
      const kids = this.nodes.kids[id];
      for (let i = 0; i < props.length; i++) {
        const x = listed === null ? readProp(v, props[i]) : listed[i] ? valueAt(v, props[i]) : void 0;
        this.verify(w, x, kids === null ? -1 : kids[i], id, i);
      }
    }
    extraProps(type, v) {
      for (const k in v) {
        if (!type.propIndex.has(k) && !dropped(valueAt(v, k))) {
          fail("OUT_OF_SYNC", `Cannot encode snapshot: property "${k}" is not in type "${type.name}" (pass the state the encoded patches produced)`);
        }
      }
    }
    verifyMap(w, v, id, suppliedKeys) {
      const t = this.nodes;
      const m = t.mapOf(id);
      const keys = m.keys;
      const keyIds = m.keyIds;
      const kids = t.kids[id];
      this.run(id);
      w.header(FIXMAP, MAP, keys.length);
      for (let s = 0; s < keys.length; s++) {
        const key = keys[s];
        if (key === void 0) {
          w.u8(KEY_HOLE);
          continue;
        }
        if (keyIds[s] >= 0) {
          w.varint(refToken(keyIds[s]));
        } else {
          this.literalKey(w, key);
        }
        const x = suppliedKeys.delete(key) ? valueAt(v, key) : void 0;
        this.verify(w, x, kids === null ? -1 : kids[s], id, s);
      }
      for (const k of suppliedKeys) {
        if (!dropped(valueAt(v, k))) {
          fail("OUT_OF_SYNC", `Cannot encode snapshot: key "${k}" is not in the schema on path ${this.pathTo(t.parent[id], t.pos[id])} (pass the state the encoded patches produced)`);
        }
      }
    }
    /** @internal */
    mismatch(parent, pos) {
      return fail("OUT_OF_SYNC", `Cannot encode snapshot: the state differs from the schema on path ${this.pathTo(parent, pos)} (pass the state the encoded patches produced)`);
    }
    /** extends the pre-order id runs with the next visited node */
    run(id) {
      if (id === this.runEnd) {
        this.runEnd++;
        return;
      }
      this.flushRun();
      this.runs[2 * this.nRuns] = id;
      this.runs[2 * this.nRuns + 1] = 0;
      this.runEnd = id + 1;
    }
    flushRun() {
      if (this.runEnd < 0) {
        return;
      }
      const i = 2 * this.nRuns;
      this.runs[i + 1] = this.runEnd - this.runs[i];
      this.nRuns++;
      if (2 * this.nRuns + 2 > this.runs.length) {
        const next = new Int32Array(this.runs.length * 2);
        next.set(this.runs);
        this.runs = next;
      }
      this.runEnd = -1;
    }
    /** JSON pointer of position `pos` under `parent` (parent -1 = the root itself, path "") */
    pathTo(parent, pos) {
      if (parent < 0) {
        return "";
      }
      const t = this.nodes;
      return this.pathTo(t.parent[parent], t.pos[parent]) + "/" + t.segment(this.types, parent, pos);
    }
    // ------------------------------------------------------------------ detached mode (oldValue, encodeValue)
    detached(w, v) {
      if (typeof v !== "object" || v === null) {
        this.prim(w, v);
      } else if (Array.isArray(v)) {
        this.detachedArray(w, v);
      } else {
        const r = this.registry.classify(v);
        if (r === K_TOJSON) {
          this.detachedJSON(w, jsonOf(v));
        } else {
          this.detachedObject(w, v, r, true);
        }
      }
    }
    /** the result of a toJSON call: classified without calling toJSON again */
    detachedJSON(w, v) {
      if (typeof v !== "object" || v === null || Array.isArray(v)) {
        this.detached(w, v);
      } else {
        this.detachedObject(w, v, this.registry.classifyResult(v), false);
      }
    }
    detachedArray(w, v) {
      const n = v.length;
      if (n > this.maxArrayLength) {
        tooLarge(n, this.maxArrayLength);
      }
      if (++this.depth > MAX_DEPTH) {
        tooDeep("encode value");
      }
      w.header(FIXARRAY, ARRAY, n);
      for (let i = 0; i < n; i++) {
        this.detached(w, v[i]);
      }
      this.depth--;
    }
    detachedObject(w, v, r, json) {
      if (r >= 0) {
        const props = this.types[r].props;
        if (++this.depth > MAX_DEPTH) {
          tooDeep("encode value");
        }
        w.typed(r);
        for (let i = 0; i < props.length; i++) {
          this.detached(w, readProp(v, props[i]));
        }
        this.depth--;
      } else if (r === K_MAP) {
        this.detachedMap(w, v, json);
      } else if (r <= K_PARTIAL) {
        this.detachedPartial(w, this.types[K_PARTIAL - r], v);
      } else {
        this.leaf(w, v, r);
      }
    }
    /** a typed object (K_PARTIAL) whose props are read only when for…in lists them */
    detachedPartial(w, type, v) {
      const props = type.props;
      const listed = listedProps(type, v);
      if (++this.depth > MAX_DEPTH) {
        tooDeep("encode value");
      }
      w.typed(type.index);
      for (let i = 0; i < props.length; i++) {
        this.detached(w, listed[i] ? valueAt(v, props[i]) : void 0);
      }
      this.depth--;
    }
    detachedMap(w, v, json) {
      const c = keyCount(v);
      if (c & TOJSON_KEY && json) {
        const method = toJSONMethod(v);
        if (method !== void 0) {
          this.detachedJSON(w, Reflect.apply(method, v, []));
          return;
        }
      }
      const n = countOf(c);
      if (++this.depth > MAX_DEPTH) {
        tooDeep("encode value");
      }
      w.header(FIXMAP, MAP, n);
      const idOf = this.refKeys && this.keys.count ? this.keys.idOf : null;
      let written = 0;
      for (const k in v) {
        const id = idOf === null ? void 0 : idOf.get(k);
        if (id !== void 0) {
          w.varint(refToken(id));
        } else {
          if (!wellFormed(k)) {
            badKey(k);
          }
          this.literalKey(w, k);
        }
        this.detached(w, valueAt(v, k));
        written++;
      }
      if (written !== n) {
        changedWhileEncoding();
      }
      this.depth--;
    }
    // ------------------------------------------------------------------ snapshot assembly
    /** `fresh`: a reset snapshot, whose literal keys enter the key table as in patch values (no key section) */
    assemble(withTypes, trivialIds, fresh) {
      const t = this.nodes;
      const keys = this.keys;
      const declares = this.types.length > 0 || this.strings.length > 0;
      let flags = 0;
      if (withTypes && this.types.length) {
        flags |= F_TYPES;
      }
      if (withTypes && this.strings.length) {
        flags |= F_STRINGS;
      }
      if (!withTypes && declares) {
        flags |= F_FINGERPRINT;
      }
      if (this.sessionCheck) {
        flags |= F_EPOCH;
      }
      if (this.maxKeys !== DEFAULT_MAX_KEYS) {
        flags |= F_MAXKEYS;
      }
      if (keys.count) {
        flags |= fresh ? F_ADDKEYS : F_KEYS;
      }
      if (!trivialIds) {
        flags |= F_IDS;
      }
      const pool = this.poolBytes;
      pool.reset(MAX_RETAINED_WRITER);
      if (this.pool.length) {
        pool.ensureUtf8(0, this.pool, this.pool.length);
        pool.pos = textEncoder.encodeInto(this.pool, pool.buf).written;
        this.pool = "";
        flags |= F_POOL;
      }
      let keySection = null;
      let keysEnd = 0;
      if (flags & F_KEYS) {
        keySection = new Writer(256, false);
        keysEnd = writeKeySection(keySection, keys);
      }
      let trailer = null;
      let holes = 0;
      if (flags & F_IDS) {
        let end = 0;
        for (let i = 0; i < 2 * this.nRuns; i += 2) {
          end = Math.max(end, this.runs[i] + this.runs[i + 1]);
        }
        holes = end - t.live;
        trailer = new Writer(64, false);
        trailer.varint(end);
        writeIdRuns(trailer, this.runs, this.nRuns);
      }
      if (flags & F_TYPES && this.typeBytes === null) {
        this.typeBytes = encodeTypes(this.types);
      }
      if (flags & F_STRINGS && this.stringBytes === null) {
        this.stringBytes = encodeStrings(this.strings);
      }
      if (flags & F_FINGERPRINT && this.fingerprint < 0) {
        this.fingerprint = fingerprint(this.types, this.strings);
      }
      const out = assembleSnapshot({
        flags,
        fingerprint: this.fingerprint,
        epoch: this.epoch,
        typeBytes: flags & F_TYPES ? this.typeBytes : null,
        stringBytes: flags & F_STRINGS ? this.stringBytes : null,
        maxKeys: this.maxKeys,
        keys: keySection,
        body: this.body,
        trailer,
        pool
      });
      this.body.reset(MAX_RETAINED_WRITER);
      pool.reset(MAX_RETAINED_WRITER);
      const free = Math.max(holes, keysEnd - keys.count);
      if (free > freeIdAllowance(out.length)) {
        fail("LIMIT", `Cannot encode snapshot: ${free} free ids below live ones are more than a decoder accepts for ${out.length} bytes (the schema once held far more nodes or keys than now; call reset(state))`);
      }
      return out;
    }
  };

  // src/snapshot/reader.ts
  var ALL_FLAGS = F_TYPES | F_STRINGS | F_KEYS | F_IDS | F_POOL | F_MAXKEYS | F_ADDKEYS | F_FINGERPRINT | F_EPOCH;
  var NO_TYPES = [];
  var NO_STRINGS = [];
  var SnapshotReader = class {
    constructor(reader, ownTypes, ownStrings) {
      this.reader = reader;
      this.ownTypes = ownTypes;
      this.ownStrings = ownStrings;
      this.ownFingerprint = -1;
      this.lastTypeBytes = null;
      this.lastTypes = [];
    }
    readHeader(snapshot, length) {
      const r = this.reader;
      if (length === 0 || snapshot[0] !== SNAPSHOT) {
        fail("MALFORMED", "Cannot decode state: not a snapshot (decode patch messages with decode)");
      }
      r.pos = 1;
      const flags = r.varint();
      if (flags > ALL_FLAGS) {
        r.malformed();
      }
      const sections = flags & (F_IDS | F_POOL);
      const bodyLength = sections ? r.varint() : 0;
      const trailerLength = sections === (F_IDS | F_POOL) ? r.varint() : 0;
      let print = -1;
      if (flags & F_FINGERPRINT) {
        r.need(4);
        const b = r.buf;
        const p = r.pos;
        print = (b[p] | b[p + 1] << 8 | b[p + 2] << 16 | b[p + 3] << 24) >>> 0;
        r.pos = p + 4;
      }
      const epoch = flags & F_EPOCH ? r.varint() : -1;
      let types = flags & F_TYPES ? this.readTypes() : NO_TYPES;
      let strings = flags & F_STRINGS ? this.readStrings() : NO_STRINGS;
      if (flags & F_FINGERPRINT) {
        if (this.ownFingerprint < 0) {
          this.ownFingerprint = fingerprint(this.ownTypes, this.ownStrings);
        }
        if (print !== this.ownFingerprint) {
          fail("OUT_OF_SYNC", "Cannot decode state: the encoder declares other types or strings than this decoder (create the PatchDecoder with the same types and strings, or send snapshots with types)");
        }
        types = this.ownTypes;
        strings = this.ownStrings;
      }
      const maxKeys = flags & F_MAXKEYS ? r.varint() : DEFAULT_MAX_KEYS;
      if (maxKeys >= MAX_OPTION_VALUE) {
        r.malformed();
      }
      return { flags, bodyLength, trailerLength, epoch, types, strings, maxKeys };
    }
    /** type table; reused when the bytes equal the last one seen (reconnects) */
    readTypes() {
      const r = this.reader;
      const start = r.pos;
      const last = this.lastTypeBytes;
      if (last !== null && last.length <= r.end - start) {
        const b = r.buf;
        let i = 0;
        while (i < last.length && b[start + i] === last[i]) {
          i++;
        }
        if (i === last.length) {
          r.pos = start + i;
          return this.lastTypes;
        }
      }
      const n = r.varint();
      if (n > MAX_TYPES) {
        r.malformed();
      }
      r.need(n);
      const budget = newPeerBudget();
      const types = [];
      for (let i = 0; i < n; i++) {
        const name = this.inlineString();
        const p = r.varint();
        r.need(p);
        const props = [];
        for (let j = 0; j < p; j++) {
          props.push(this.inlineString());
        }
        types.push(new TypeInfo(i, name, props, budget));
      }
      const bytes = new Uint8Array(r.pos - start);
      bytes.set(r.buf.subarray(start, r.pos));
      this.lastTypeBytes = bytes;
      this.lastTypes = types;
      return types;
    }
    readStrings() {
      const r = this.reader;
      const n = r.varint();
      r.need(n);
      const list = [];
      for (let i = 0; i < n; i++) {
        list.push(this.inlineString());
      }
      return list;
    }
    /** live entries: ascending id runs below maxKeys, each id once; their gaps are bounded by the message size */
    readKeySection(maxKeys, messageLength) {
      const r = this.reader;
      const k = r.varint();
      if (k > maxKeys) {
        r.malformed();
      }
      r.need(k);
      const n = r.varint();
      r.need(n * 2);
      const ids = new Int32Array(k);
      let count = 0;
      let end = 0;
      for (let i = 0; i < n; i++) {
        const start = end + r.varint();
        const len = r.varint();
        end = start + len;
        if (len === 0 || end > maxKeys || count + len > k) {
          r.malformed();
        }
        for (let id = start; id < end; id++) {
          ids[count++] = id;
        }
      }
      if (count !== k || end - k > freeIdAllowance(messageLength)) {
        r.malformed();
      }
      const strings = [];
      for (let i = 0; i < k; i++) {
        strings.push(this.inlineString());
      }
      return { ids, strings, end };
    }
    /**
     * nextId and the pre-order id runs; every node takes a body byte, and the free ids below nextId are bounded by
     * the message size (nextId may exceed the highest live id + 1, which the encoder sends: the rest is free)
     */
    readIdTrailer(snapshot, start, end, bodyLength, length) {
      const r = this.reader;
      r.init(snapshot, start, end);
      const nextId = r.varint();
      const runs = readIdRuns(r);
      if (r.pos !== end) {
        r.malformed();
      }
      let live = 0;
      for (let i = 0; i < runs.length; i += 2) {
        if (runs[i] + runs[i + 1] > nextId) {
          r.malformed();
        }
        live += runs[i + 1];
      }
      if (live > bodyLength || nextId - live > freeIdAllowance(length)) {
        r.malformed();
      }
      return { nextId, runs };
    }
    inlineString() {
      const r = this.reader;
      const b = r.u8();
      if (b >= FIXSTR && b < FIXTYPED) {
        return r.units(b & FIXSTR_MASK);
      }
      if (b === STR) {
        return r.bytesStr(r.varint());
      }
      return r.malformed();
    }
  };

  // src/codec/properties.ts
  var define = (target, key, value) => {
    Object.defineProperty(target, key, { __proto__: null, value, enumerable: true, writable: true, configurable: true });
  };

  // src/replay/bound.ts
  var recordBoundChange = (changes, target, key) => {
    if (changes) {
      changes.targets.push(target);
      changes.keys.push(key);
    }
  };
  var notifyBoundChanges = (changes, listener) => {
    let firstError;
    for (let i = 0; i < changes.targets.length; i++) {
      try {
        listener(changes.targets[i], changes.keys[i]);
      } catch (value) {
        firstError ?? (firstError = { value });
      }
    }
    if (firstError) {
      throw firstError.value;
    }
  };
  function writeBound(target, key, op, value, changes) {
    if (typeof key === "number") {
      const array = target;
      if (op === OP_ADD) {
        array.splice(key, 0, value);
      } else if (op === OP_REMOVE) {
        array.splice(key, 1);
      } else {
        array[key] = value;
      }
    } else if (op === OP_REMOVE || value === void 0) {
      delete target[key];
    } else if (op === OP_ADD) {
      if (key in target) {
        define(target, key, value);
      } else {
        target[key] = value;
      }
    } else {
      target[key] = value;
    }
    recordBoundChange(changes, target, key);
  }

  // src/decoder.ts
  var OBJECT_PROTO2 = Object.prototype;
  var hasOwn2 = OBJECT_PROTO2.hasOwnProperty;
  var readOnly = (key) => {
    const d = Object.getOwnPropertyDescriptor(OBJECT_PROTO2, key);
    if (d === void 0) {
      return false;
    }
    return hasOwn2.call(d, "value") ? d.writable === false : d.set === void 0;
  };
  var setProp = function(target, key, value) {
    "use strict";
    if (key === "__proto__") {
      define(target, key, value);
    } else {
      if (checked && key in OBJECT_PROTO2) {
        newCall();
      }
      try {
        target[key] = value;
      } catch (e) {
        if (!readOnly(key)) {
          throw e;
        }
        define(target, key, value);
      }
    }
  };
  var setTypedProp = (target, key, value) => {
    if (key in target) {
      define(target, key, value);
    } else {
      target[key] = value;
    }
  };
  var call = 0;
  var checked = false;
  var newCall = () => {
    if (checked) {
      checked = false;
      call++;
    }
  };
  var plainProps = (type) => {
    if (type.plainAt === call) {
      return true;
    }
    const props = type.props;
    for (let i = 0; i < props.length; i++) {
      if (props[i] in OBJECT_PROTO2) {
        return false;
      }
    }
    type.plainAt = call;
    checked = true;
    return true;
  };
  var PatchDecoder = class {
    constructor(options, registry) {
      this.binding = false;
      const o = optionsObject(options, DECODER_OPTIONS);
      this.reader = new Reader();
      this.keys = new KeyTable();
      this.nodes = new NodeTable(this.keys, false);
      const types = registry ?? TypeRegistry.from(o["types"]);
      types.validate();
      this.ownTypes = types.types;
      this.types = this.ownTypes;
      this.ownStrings = stringsOption(o["strings"]);
      this.strings = this.ownStrings;
      this.snapshots = new SnapshotReader(this.reader, this.ownTypes, this.ownStrings);
      this.codegen = codegenOption(o["codegen"]);
      this.inSnapshot = false;
      this.patchKeys = false;
      this.ids = null;
      this.idRun = 0;
      this.idNext = 0;
      this.idLeft = 0;
      this.lastKeyId = -1;
      this.poisoned = true;
      this.hasSession = false;
      this.inValue = false;
      this.lastParent = -1;
      this.epoch = -1;
      this.depth = 0;
      this.active = false;
    }
    /** the start of a decoding call: none of this decoder may be running (a setter on Object.prototype may call one) */
    enter(what) {
      if (this.active) {
        fail("REENTRANT", `Cannot decode ${what}: decodeState, decode or decodeValue of this decoder is running (called from a setter on Object.prototype)`);
      }
      this.active = true;
    }
    /** the end of a call: the input is not kept (it may be a large receive buffer), and a type's check lasts one call */
    end(r) {
      this.active = false;
      r.release();
      newCall();
    }
    /** @internal a decoding call is running on this decoder (the value functions then decode with another one) */
    get busy() {
      return this.active;
    }
    get stats() {
      return { nodes: this.nodes.live, freeIds: this.nodes.heap.n, keys: this.keys.count, types: this.types.length };
    }
    // ------------------------------------------------------------------ snapshot
    /**
     * Decodes a snapshot: returns the state and replaces the schema. `T` is not checked (the state is whatever
     * the encoder sent). A snapshot that fails before its body leaves the decoder as it was.
     */
    decodeState(input) {
      if (this.nodes.refs && !this.binding) {
        fail("UNSUPPORTED", "Bound replicas require bindState()");
      }
      this.enter("state");
      const r = this.reader;
      try {
        const snapshot = inputBytes(input, "state");
        r.what = "state";
        this.nodes.what = "decode state";
        return this.readState(snapshot, snapshot.length);
      } finally {
        this.end(r);
      }
    }
    readState(snapshot, end) {
      const r = this.reader;
      r.init(snapshot, 0, end);
      const h = this.snapshots.readHeader(snapshot, end);
      const keySection = h.flags & F_KEYS ? this.snapshots.readKeySection(h.maxKeys, end) : null;
      const bodyStart = r.pos;
      const sections = h.flags & (F_IDS | F_POOL);
      const bodyEnd = sections ? bodyStart + h.bodyLength : end;
      const poolStart = sections === (F_IDS | F_POOL) ? bodyEnd + h.trailerLength : h.flags & F_IDS ? end : bodyEnd;
      if (bodyEnd > end || poolStart > end) {
        r.malformed();
      }
      const trailer = h.flags & F_IDS ? this.snapshots.readIdTrailer(snapshot, bodyEnd, poolStart, bodyEnd - bodyStart, end) : null;
      this.poisoned = true;
      this.hasSession = true;
      const t = this.nodes;
      const keys = this.keys;
      t.clear();
      this.types = h.types;
      this.strings = h.strings;
      this.epoch = h.epoch;
      keys.max = h.maxKeys;
      if (keySection !== null) {
        for (let i = 0; i < keySection.ids.length; i++) {
          keys.set(keySection.ids[i], keySection.strings[i]);
        }
        keys.nextId = keySection.end;
      }
      if (trailer !== null) {
        t.reserve(trailer.nextId);
        t.nextId = trailer.nextId;
        this.ids = trailer.runs;
        this.idRun = 0;
        this.idLeft = 0;
      }
      let state;
      try {
        r.init(snapshot, bodyStart, bodyEnd);
        if (h.flags & F_POOL) {
          r.pool = decodeUtf8(snapshot, poolStart, end);
        }
        this.inSnapshot = true;
        this.patchKeys = (h.flags & F_ADDKEYS) !== 0;
        state = this.readValue(-1, 0);
        if (r.pos !== bodyEnd) {
          this.trailing(bodyEnd - r.pos);
        }
        if (r.poolPos !== r.pool.length) {
          r.malformed();
        }
        if (trailer !== null) {
          if (this.idLeft !== 0 || this.idRun !== trailer.runs.length / 2) {
            r.malformed();
          }
          t.rebuildFree();
        }
        if (!keys.rebuildFree()) {
          r.malformed();
        }
      } finally {
        this.inSnapshot = false;
        this.ids = null;
        r.pool = "";
      }
      this.poisoned = false;
      return state;
    }
    // ------------------------------------------------------------------ patches
    /**
     * Install a snapshot and bind its containers for direct in-place replay.
     * Treat the returned live document as read-only outside this decoder.
     * A header failure preserves a healthy binding. A failed body requires a new snapshot.
     */
    bindState(message) {
      if (this.active) {
        this.enter("state");
      }
      const old = this.nodes.refs;
      this.nodes.refs = [];
      this.binding = true;
      try {
        return this.decodeState(message);
      } catch (error) {
        this.nodes.refs = this.poisoned ? null : old;
        throw error;
      } finally {
        this.binding = false;
      }
    }
    /**
     * Replay a frame into the bound document without allocating JSON patches.
     * A partially applied frame poisons this session. Discard its replica on failure
     * and use bindState() to install the next snapshot before consuming more frames.
     * An optional listener receives each changed container and key in wire order,
     * after the complete frame succeeds. It observes the final state of the frame.
     * Listener errors are rethrown after dispatch without invalidating the replica.
     */
    applyBound(message, onChange) {
      this.enter("patch");
      const r = this.reader;
      try {
        if (!this.nodes.refs) {
          fail("POISONED", "Call bindState() before applyBound()");
        }
        this.begin(message);
        if (!onChange) {
          while (r.pos < r.end) {
            this.op(true);
          }
          this.poisoned = false;
          return;
        }
        const changes = { targets: [], keys: [] };
        while (r.pos < r.end) {
          this.op(true, changes);
        }
        this.poisoned = false;
        notifyBoundChanges(changes, onChange);
      } finally {
        this.end(r);
      }
    }
    /** decodes a patch message (zero or more ops) and applies it to the schema */
    decode(message) {
      if (this.nodes.refs) {
        fail("UNSUPPORTED", "Bound replicas require applyBound()");
      }
      this.enter("patch");
      const r = this.reader;
      try {
        this.begin(message);
        const out = [];
        while (r.pos < r.end) {
          out.push(this.op());
        }
        this.poisoned = false;
        return out;
      } finally {
        this.end(r);
      }
    }
    /** @internal decodes a message of exactly one op */
    decodeOne(message) {
      if (this.nodes.refs) {
        fail("UNSUPPORTED", "Bound replicas require applyBound()");
      }
      this.enter("patch");
      const r = this.reader;
      try {
        this.begin(message);
        const patch = this.op();
        if (r.pos !== r.end) {
          this.trailing(r.end - r.pos);
        }
        this.poisoned = false;
        return patch;
      } finally {
        this.end(r);
      }
    }
    begin(input) {
      const message = inputBytes(input, "patch");
      if (this.poisoned) {
        fail("POISONED", this.hasSession ? `Cannot decode patch: an earlier error left the schema half-updated (${RESYNC})` : "Cannot decode patch: no session (decode a snapshot first)");
      }
      const r = this.reader;
      r.init(message, 0, message.length);
      r.what = "patch";
      this.nodes.what = "decode patch";
      this.patchKeys = true;
      this.lastParent = -1;
      if (this.epoch >= 0 && r.u8() !== (this.epoch & EPOCH_MASK)) {
        if (message[0] === SNAPSHOT) {
          this.isSnapshot();
        }
        fail("OUT_OF_SYNC", `Cannot decode patch: the message is from another session (${RESYNC})`);
      }
    }
    isSnapshot() {
      return fail("MALFORMED", "Cannot decode patch: the message is a snapshot (decode it with decodeState)");
    }
    trailing(n) {
      return fail("MALFORMED", `Cannot decode ${this.reader.what}: ${n} trailing ${n === 1 ? "byte" : "bytes"}`);
    }
    op(bound = false, changes) {
      const r = this.reader;
      const t = this.nodes;
      const b = r.u8();
      const code = b >> OP_SHIFT;
      if (code > OP_REMOVE_OLD) {
        if (b === SNAPSHOT) {
          this.isSnapshot();
        }
        r.malformed();
      }
      let parent;
      if (b & SAME_PARENT) {
        parent = this.lastParent;
        if (parent < 0) {
          r.malformed();
        }
      } else {
        parent = r.varint();
        this.lastParent = parent;
      }
      if (parent < 0 || parent >= t.nextId || t.kind[parent] === FREE) {
        fail("OUT_OF_SYNC", `Cannot decode patch: unknown node ${parent} (${RESYNC})`);
      }
      let pos = b & INDEX_MASK;
      if (pos === INDEX_ESCAPE) {
        pos += r.varint();
      }
      const kind = t.kind[parent];
      if (code === OP_ADD_KEY) {
        if (pos !== 0) {
          r.malformed();
        }
        if (kind !== MAP_NODE) {
          this.missing(parent);
        }
        const token = r.varint();
        if (token === KEY_HOLE) {
          r.malformed();
        }
        this.poisoned = true;
        const key2 = this.slotKey(token);
        const slot = t.mapAppend(parent, key2, this.lastKeyId);
        const path2 = bound ? "" : this.pathOf(parent) + "/" + escapeKey(key2);
        const value2 = this.readValue(parent, slot);
        if (value2 === void 0) {
          t.setKid(parent, slot, ABSENT);
        }
        if (bound) {
          writeBound(t.refs[parent], key2, OP_ADD, value2, changes);
          return;
        }
        return { op: "add", path: path2, value: value2 };
      }
      const base = code > OP_REMOVE ? code - OP_OLD_OFFSET : code;
      const ok = kind === ARRAY_NODE ? pos < t.size[parent] || pos === t.size[parent] && base === OP_ADD : (kind === TYPED_NODE ? pos < t.size[parent] : t.hasSlot(parent, pos)) && (base === OP_ADD || t.kid(parent, pos) !== ABSENT);
      if (!ok) {
        this.missing(parent);
      }
      if (bound && code === OP_REPLACE && kind === TYPED_NODE && t.kid(parent, pos) === -1) {
        const tag = r.buf[r.pos];
        if (tag !== void 0 && (tag < FIXTYPED || tag >= FIXNEG || tag === NULL || tag === FALSE || tag === TRUE || tag === FLOAT32 || tag === FLOAT64 || tag === UINT || tag === NEGINT || tag === STR || tag === DECLARED)) {
          this.poisoned = true;
          const target = t.refs[parent];
          const key2 = this.types[t.type[parent]].props[pos];
          target[key2] = this.readValue(parent, pos);
          recordBoundChange(changes, target, key2);
          return;
        }
      }
      const key = !bound ? "" : kind === ARRAY_NODE ? pos : kind === MAP_NODE ? t.mapOf(parent).keys[pos] : this.types[t.type[parent]].props[pos];
      const path = bound ? "" : this.pathOf(parent) + "/" + t.segment(this.types, parent, pos);
      this.poisoned = true;
      if (base === OP_REMOVE) {
        t.clearKid(parent, pos);
        if (kind === ARRAY_NODE) {
          t.arrayRemove(parent, pos);
        } else if (kind === MAP_NODE) {
          t.mapRemove(parent, pos);
        } else {
          t.setKid(parent, pos, ABSENT);
        }
        if (bound) {
          if (code === OP_REMOVE_OLD) {
            this.oldValue();
          }
          writeBound(t.refs[parent], key, OP_REMOVE, void 0, changes);
          return;
        }
        if (code === OP_REMOVE_OLD) {
          return { op: "remove", path, oldValue: this.oldValue() };
        }
        return { op: "remove", path };
      }
      if (kind === ARRAY_NODE && base === OP_ADD) {
        t.arrayInsert(parent, pos);
      } else {
        t.clearKid(parent, pos);
      }
      const value = this.readValue(parent, pos);
      if (value === void 0 && kind !== ARRAY_NODE) {
        t.setKid(parent, pos, ABSENT);
      }
      if (bound) {
        if (code === OP_REPLACE_OLD) {
          this.oldValue();
        }
        writeBound(t.refs[parent], key, base, value, changes);
        return;
      }
      if (code === OP_REPLACE_OLD) {
        return { op: "replace", path, value, oldValue: this.oldValue() };
      }
      return base === OP_ADD ? { op: "add", path, value } : { op: "replace", path, value };
    }
    /** the target of a valid op does not exist in this schema */
    missing(parent) {
      return fail("OUT_OF_SYNC", `Cannot decode patch: the target in node ${parent} does not exist (${RESYNC})`);
    }
    /** the JSON pointer of a node: cached (the common case inline here), else rebuilt by the node table */
    pathOf(id) {
      const t = this.nodes;
      if (id === t.root) {
        return "";
      }
      const cached2 = t.paths[id];
      if (cached2 !== null && (t.pathAt[id] === t.clock || t.pathValid(id))) {
        return cached2;
      }
      return t.computePath(this.types, id);
    }
    oldValue() {
      this.depth = 0;
      return this.readDetached();
    }
    // ------------------------------------------------------------------ values in node mode
    newId() {
      if (this.ids === null) {
        return this.nodes.nextFree();
      }
      if (this.idLeft === 0) {
        if (this.idRun * 2 >= this.ids.length) {
          this.reader.malformed();
        }
        this.idNext = this.ids[2 * this.idRun];
        this.idLeft = this.ids[2 * this.idRun + 1];
        this.idRun++;
      }
      this.idLeft--;
      const id = this.idNext++;
      if (this.nodes.kind[id] !== FREE) {
        this.reader.malformed();
      }
      return id;
    }
    /** @internal reads a value and creates its nodes under parent/pos */
    readValue(parent, pos) {
      const r = this.reader;
      if (r.pos >= r.end) {
        r.malformed();
      }
      const b = r.buf[r.pos++];
      if (b < FIXSTR) {
        return b;
      }
      if (b < FIXTYPED) {
        return this.inSnapshot ? r.pooled(b & FIXSTR_MASK) : r.units(b & FIXSTR_MASK);
      }
      if (b < FIXARRAY) {
        return this.typed(b & FIX_COUNT_MASK, parent, pos);
      }
      if (b < NULL) {
        return this.array(b & FIX_COUNT_MASK, parent, pos);
      }
      if (b >= FIXNEG) {
        return b - 256;
      }
      if (b >= FIXMAP) {
        return this.map(b & FIX_COUNT_MASK, parent, pos);
      }
      switch (b) {
        case TYPED:
          return this.typed(r.varint(), parent, pos);
        case ARRAY:
          return this.array(r.varint(), parent, pos);
        case MAP:
          return this.map(r.varint(), parent, pos);
        default:
          return this.scalar(b);
      }
    }
    /** values with tags 0xC0-0xCF that are not containers */
    scalar(b) {
      const r = this.reader;
      switch (b) {
        case NULL:
          return null;
        case UNDEF:
          return void 0;
        case FALSE:
          return false;
        case TRUE:
          return true;
        case STR: {
          const n = r.varint();
          return this.inSnapshot ? r.pooled(n) : r.bytesStr(n);
        }
        case UINT:
          return r.varint();
        case NEGINT:
          return -r.varint() - 1;
        case FLOAT32:
          return r.float32();
        case FLOAT64:
          return r.float64();
        case DATE:
          return new Date(r.float64());
        case BINARY:
          return r.binary();
        case DECLARED: {
          const i = r.varint();
          if (i >= this.strings.length) {
            fail("OUT_OF_SYNC", `Cannot decode ${r.what}: unknown declared string ${i} (create the decoder with the encoder's strings)`);
          }
          return this.strings[i];
        }
        default:
          return r.malformed();
      }
    }
    type(ti) {
      const type = this.types[ti];
      if (type === void 0) {
        fail("OUT_OF_SYNC", `Cannot decode ${this.reader.what}: unknown type ${ti} (create the decoder with the encoder's types)`);
      }
      return type;
    }
    typed(ti, parent, pos) {
      const type = this.type(ti);
      const props = type.props;
      this.reader.need(props.length);
      const t = this.nodes;
      const id = this.newId();
      t.init(id, TYPED_NODE, ti, props.length, parent, pos);
      if (this.codegen) {
        const f = type.decode;
        if (f !== null) {
          const value = f(this, id);
          if (t.refs) {
            t.refs[id] = value;
          }
          return value;
        }
        if (++type.uses >= COMPILE_AFTER && !type.interpreted) {
          type.decode = compileDecode(type);
        }
      }
      plainProps(type);
      const o = {};
      for (let i = 0; i < props.length; i++) {
        const x = this.readValue(id, i);
        if (x === void 0) {
          t.setKid(id, i, ABSENT);
        } else if (type.plainAt === call) {
          o[props[i]] = x;
        } else {
          setTypedProp(o, props[i], x);
        }
      }
      if (t.refs) {
        t.refs[id] = o;
      }
      return o;
    }
    /** @internal generated code: whether assignments make the props of the node's type own */
    plain(id) {
      return plainProps(this.types[this.nodes.type[id]]);
    }
    /** @internal generated code: marks an absent typed prop */
    absent(id, pos) {
      this.nodes.setKid(id, pos, ABSENT);
    }
    /**
     * @internal generated code: an object with absent props whose type has a prop named like a property of
     * Object.prototype (`plain` is false), from the values of its props in type order
     */
    partial(id, values) {
      const props = this.types[this.nodes.type[id]].props;
      const o = {};
      for (let i = 0; i < props.length; i++) {
        const x = values[i];
        if (x === void 0) {
          this.nodes.setKid(id, i, ABSENT);
        } else {
          setTypedProp(o, props[i], x);
        }
      }
      return o;
    }
    array(n, parent, pos) {
      this.reader.need(n);
      const id = this.newId();
      this.nodes.init(id, ARRAY_NODE, 0, n, parent, pos);
      const a = [];
      for (let i = 0; i < n; i++) {
        a.push(this.readValue(id, i));
      }
      if (this.nodes.refs) {
        this.nodes.refs[id] = a;
      }
      return a;
    }
    map(n, parent, pos) {
      const r = this.reader;
      r.need(n);
      const t = this.nodes;
      const id = this.newId();
      t.init(id, MAP_NODE, 0, 0, parent, pos);
      const o = {};
      for (let s = 0; s < n; s++) {
        const token = r.varint();
        if (token === KEY_HOLE) {
          if (!this.inSnapshot) {
            r.malformed();
          }
          t.mapHole(id);
          continue;
        }
        const key = this.slotKey(token);
        const slot = t.mapAppend(id, key, this.lastKeyId);
        const x = this.readValue(id, slot);
        if (x !== void 0) {
          setProp(o, key, x);
        } else {
          t.setKid(id, slot, ABSENT);
        }
      }
      if (t.refs) {
        t.refs[id] = o;
      }
      return o;
    }
    /**
     * Key of a new slot: a table ref (acquired) or a literal that enters the table in patch values and reset
     * snapshots. Sets `lastKeyId` to the key's table id, or -1.
     */
    slotKey(token) {
      const keys = this.keys;
      if (isRefToken(token)) {
        const id = this.tableKey(token);
        keys.refs[id]++;
        this.lastKeyId = id;
        return keys.str[id];
      }
      const key = this.literal(token);
      this.lastKeyId = this.patchKeys && keys.accepts(key) ? keys.add(key) : -1;
      return key;
    }
    /**
     * the id of a key-table token (odd), which must be a live entry: in a snapshot the entries come with it, in a
     * patch or value the session's table lacks it (a missed message)
     */
    tableKey(token) {
      const id = tokenId(token);
      if (!this.keys.live(id)) {
        if (this.inSnapshot) {
          this.reader.malformed();
        }
        fail("OUT_OF_SYNC", `Cannot decode ${this.reader.what}: unknown key ${id} (${RESYNC})`);
      }
      return id;
    }
    literal(token) {
      const n = tokenLength(token);
      return this.inSnapshot ? this.reader.pooled(n) : this.reader.bytesStr(n);
    }
    // ------------------------------------------------------------------ detached values (oldValue, decodeValue)
    readDetached() {
      const r = this.reader;
      if (r.pos >= r.end) {
        r.malformed();
      }
      const b = r.buf[r.pos++];
      if (b < FIXSTR) {
        return b;
      }
      if (b < FIXTYPED) {
        return r.units(b & FIXSTR_MASK);
      }
      if (b < FIXARRAY) {
        return this.detachedTyped(b & FIX_COUNT_MASK);
      }
      if (b < NULL) {
        return this.detachedArray(b & FIX_COUNT_MASK);
      }
      if (b >= FIXNEG) {
        return b - 256;
      }
      if (b >= FIXMAP) {
        return this.detachedMap(b & FIX_COUNT_MASK);
      }
      switch (b) {
        case TYPED:
          return this.detachedTyped(r.varint());
        case ARRAY:
          return this.detachedArray(r.varint());
        case MAP:
          return this.detachedMap(r.varint());
        default:
          return this.scalar(b);
      }
    }
    enterDetached() {
      if (++this.depth > MAX_DEPTH) {
        tooDeep("decode " + this.reader.what);
      }
    }
    detachedTyped(ti) {
      const type = this.type(ti);
      const props = type.props;
      this.reader.need(props.length);
      this.enterDetached();
      plainProps(type);
      const o = {};
      for (let i = 0; i < props.length; i++) {
        const x = this.readDetached();
        if (x === void 0) {
          continue;
        }
        if (type.plainAt === call) {
          o[props[i]] = x;
        } else {
          setTypedProp(o, props[i], x);
        }
      }
      this.depth--;
      return o;
    }
    detachedArray(n) {
      this.reader.need(n);
      this.enterDetached();
      const a = [];
      for (let i = 0; i < n; i++) {
        a.push(this.readDetached());
      }
      this.depth--;
      return a;
    }
    detachedMap(n) {
      const r = this.reader;
      r.need(n);
      this.enterDetached();
      const keys = this.keys;
      const o = {};
      for (let s = 0; s < n; s++) {
        const token = r.varint();
        let key;
        if (isRefToken(token)) {
          if (this.inValue) {
            r.malformed();
          }
          key = keys.str[this.tableKey(token)];
        } else {
          if (token === KEY_HOLE) {
            r.malformed();
          }
          key = r.bytesStr(tokenLength(token));
        }
        const x = this.readDetached();
        if (x !== void 0) {
          setProp(o, key, x);
        }
      }
      this.depth--;
      return o;
    }
    /**
     * decodes a value written by `encodeValue`; `T` is not checked. A value is self-contained: it is read with this
     * decoder's declared types and strings, whatever its session.
     */
    decodeValue(input) {
      this.enter("value");
      const r = this.reader;
      const types = this.types;
      const strings = this.strings;
      try {
        const bytes = inputBytes(input, "value");
        const end = bytes.length;
        r.init(bytes, 0, end);
        r.what = "value";
        this.depth = 0;
        this.types = this.ownTypes;
        this.strings = this.ownStrings;
        this.inValue = true;
        const v = this.readDetached();
        if (r.pos !== end) {
          this.trailing(end - r.pos);
        }
        return v;
      } finally {
        this.types = types;
        this.strings = strings;
        this.inValue = false;
        this.end(r);
      }
    }
  };

  // src/apply.ts
  var hasOwn3 = Object.prototype.hasOwnProperty;
  var badPath = (path) => fail("BAD_PATH", `Cannot apply decoded patch: invalid target ${path}`);
  var applyDecodedPatches = (state, patches) => {
    let descriptor;
    for (const patch of patches) {
      const { path, op } = patch;
      if (!path.startsWith("/")) {
        badPath(path);
      }
      let node = state;
      let start = 1;
      for (let end = path.indexOf("/", start); end !== -1; end = path.indexOf("/", start)) {
        const key2 = unescapeKey(path.slice(start, end));
        if (key2 === void 0 || node === null || typeof node !== "object" || !hasOwn3.call(node, key2)) {
          return badPath(path);
        }
        node = node[key2];
        start = end + 1;
      }
      const key = unescapeKey(path.slice(start));
      if (key === void 0 || node === null || typeof node !== "object") {
        return badPath(path);
      }
      if (Array.isArray(node)) {
        const index = parseIndex(key, 0, key.length);
        if (index < 0 || index > node.length || index === node.length && op !== "add") {
          badPath(path);
        }
        if (op === "add") {
          node.splice(index, 0, patch.value);
        } else if (op === "remove") {
          node.splice(index, 1);
        } else {
          node[index] = patch.value;
        }
        continue;
      }
      const record = node;
      if (op !== "add" && !hasOwn3.call(record, key)) {
        badPath(path);
      }
      if (op === "remove" || patch.value === void 0) {
        delete record[key];
      } else {
        descriptor ?? (descriptor = { __proto__: null, value: void 0, enumerable: true, writable: true, configurable: true });
        descriptor.value = patch.value;
        Object.defineProperty(record, key, descriptor);
      }
    }
  };

  // src/value.ts
  var none;
  var byOptions = /* @__PURE__ */ new WeakMap();
  var read = (options) => {
    const o = optionsObject(options, VALUE_OPTIONS);
    const registry = TypeRegistry.from(o["types"]);
    return { registry, options: { strings: stringsOption(o["strings"]) }, encoder: void 0, decoder: void 0 };
  };
  var codecsFor = (options) => {
    if (options === void 0) {
      return none ?? (none = read(void 0));
    }
    let codecs = byOptions.get(options);
    if (codecs === void 0) {
      codecs = read(options);
      byOptions.set(options, codecs);
    }
    return codecs;
  };
  var encodeValue = (value, options) => {
    const c = codecsFor(options);
    return (c.encoder ?? (c.encoder = new PatchEncoder(c.options, c.registry))).encodeValue(value);
  };
  var decodeValue = (bytes, options) => {
    const c = codecsFor(options);
    let d = c.decoder ?? (c.decoder = new PatchDecoder(c.options, c.registry));
    if (d.busy) {
      d = new PatchDecoder(c.options, c.registry);
    }
    return d.decodeValue(bytes);
  };

  // src/patchpack.ts
  var PatchPack = class {
    constructor(types) {
      this.registry = TypeRegistry.from(types);
      this.encoder = null;
      this.decoder = null;
      this.valueEncoder = null;
      this.valueDecoder = null;
    }
    /**
     * The first call starts a session (`reset`). Later calls return a snapshot of the session (`snapshot`); when
     * the state no longer matches it (or an earlier error poisoned the encoder), `updateSchema` (default true)
     * starts a new session from the state instead (`reset`: clients must decode this snapshot before its patches),
     * and `updateSchema: false` throws.
     */
    encodeState(state, includeTypes = true, updateSchema = true) {
      const options = { types: Boolean(includeTypes) };
      if (this.encoder === null) {
        this.encoder = new PatchEncoder({}, this.registry);
        return this.encoder.reset(state, options);
      }
      if (!updateSchema) {
        return this.encoder.snapshot(state, options);
      }
      try {
        return this.encoder.snapshot(state, options);
      } catch (e) {
        if (!(e instanceof PatchpackError) || e.code !== "OUT_OF_SYNC" && e.code !== "POISONED" && e.code !== "LIMIT") {
          throw e;
        }
        return this.encoder.reset(state, options);
      }
    }
    /** `T` is not checked (the state is whatever the encoder sent) */
    decodeState(buffer) {
      return this.client().decodeState(buffer);
    }
    encodePatch(patch, _updateSchema) {
      if (this.encoder === null) {
        fail("POISONED", "Cannot encode patch: no session (call encodeState(state) first)");
      }
      return this.encoder.encode(patch);
    }
    decodePatch(buffer) {
      return this.client().decodeOne(buffer);
    }
    /** a value without a session (as `encodeValue`), with this instance's types */
    encode(value) {
      return (this.valueEncoder ?? (this.valueEncoder = new PatchEncoder({}, this.registry))).encodeValue(value);
    }
    /** a value (as `decodeValue`); called while this instance decodes a value (from a setter), with a new decoder */
    decode(buffer) {
      let d = this.valueDecoder ?? (this.valueDecoder = new PatchDecoder({}, this.registry));
      if (d.busy) {
        d = new PatchDecoder({}, this.registry);
      }
      return d.decodeValue(buffer);
    }
    /** a value without a session and without types (as `encodeValue`) */
    static encode(value) {
      return encodeValue(value);
    }
    static decode(buffer) {
      return decodeValue(buffer);
    }
    client() {
      return this.decoder ?? (this.decoder = new PatchDecoder({}, this.registry));
    }
  };
  return __toCommonJS(index_exports);
})();
