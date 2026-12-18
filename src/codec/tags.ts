// Wire constants. Section names refer to docs/spec.md.

// ------------------------------------------------------------------ value tags (SPEC "Values")

/** 0x00-0x7F: int 0..127 in the tag byte */
export const FIXINT_MAX = 0x7f
/** 0x80-0x9F: string of 0..31 UTF-16 units */
export const FIXSTR = 0x80
export const FIXSTR_MAX = 31
/** 0xA0-0xAF: typed object, type 0..15 */
export const FIXTYPED = 0xa0
/** 0xB0-0xBF: array of 0..15 items */
export const FIXARRAY = 0xb0
/** 0xD0-0xDF: map of 0..15 slots */
export const FIXMAP = 0xd0
/** 0xE0-0xFF: int -32..-1 */
export const FIXNEG = 0xe0
export const FIXNEG_MIN = -32
/** count (type index, length, slots) folded into a FIXTYPED / FIXARRAY / FIXMAP tag: 0..15 */
export const FIX_COUNT_MAX = 15
/** low bits of a FIXSTR tag (the length) */
export const FIXSTR_MASK = 0x1f
/** low bits of a FIXTYPED / FIXARRAY / FIXMAP tag (the count) */
export const FIX_COUNT_MASK = 0x0f

export const NULL = 0xc0
/** undefined / absent */
export const UNDEF = 0xc1
export const FALSE = 0xc2
export const TRUE = 0xc3
/** long string: varint length, then bytes (inline) or nothing (pooled) */
export const STR = 0xc4
/** varint uint >= 128 */
export const UINT = 0xc5
/** varint n, value = -n - 1 */
export const NEGINT = 0xc6
export const FLOAT32 = 0xc7
export const FLOAT64 = 0xc8
/** varint type index >= 16, then props */
export const TYPED = 0xc9
/** varint length >= 16, then items */
export const ARRAY = 0xca
/** varint slot count >= 16, then entries */
export const MAP = 0xcb
/** float64 ms */
export const DATE = 0xcc
/** varint length + bytes */
export const BINARY = 0xcd
/** varint index into the declared strings */
export const DECLARED = 0xce

// ------------------------------------------------------------------ map key tokens (SPEC "Values")

/** key token 0: a hole (snapshots only) */
export const KEY_HOLE = 0
/** token of a literal key of n bytes (inline) or n UTF-16 units (pooled): even, at least 2 */
export const literalToken = (n: number): number => (n + 1) * 2
/** token of a reference to key-table entry `id`: odd */
export const refToken = (id: number): number => id * 2 + 1
/** the length of a literal key token (even) */
export const tokenLength = (token: number): number => token / 2 - 1
/** whether a key token is a reference to a key-table entry (odd) */
export const isRefToken = (token: number): boolean => (token & 1) === 1
/** the key-table id of a reference token (odd) */
export const tokenId = (token: number): number => (token - 1) / 2

// ------------------------------------------------------------------ patch ops (SPEC "Patch message")

/** op code = high 3 bits of the op byte */
export const OP_SHIFT = 5
export const OP_ADD = 0
export const OP_REPLACE = 1
export const OP_REMOVE = 2
export const OP_ADD_KEY = 3
export const OP_REPLACE_OLD = 4
export const OP_REMOVE_OLD = 5
/** replace / remove + this = the same op with an oldValue */
export const OP_OLD_OFFSET = 3
export const SAME_PARENT = 0x10
/** low 4 bits of the op byte: the index, 15 = escaped (varint index - 15 follows) */
export const INDEX_MASK = 0x0f
export const INDEX_ESCAPE = 15

// ------------------------------------------------------------------ snapshot (SPEC "Snapshot")

/** first byte of a snapshot */
export const SNAPSHOT = 0xf0

export const F_TYPES = 1
export const F_STRINGS = 2
export const F_KEYS = 4
export const F_IDS = 8
export const F_POOL = 16
export const F_MAXKEYS = 32
/** literal map keys in the body enter the key table, as in patch values (reset snapshots) */
export const F_ADDKEYS = 64
/** 4-byte fingerprint of the encoder's declared types and strings, sent instead of them */
export const F_FINGERPRINT = 128
/** session epoch follows; every patch message of the session starts with its low byte */
export const F_EPOCH = 256
/** low byte of the epoch in a patch message */
export const EPOCH_MASK = 0xff

// ------------------------------------------------------------------ wire rules: both sides must agree on them

/** maximum UTF-16 length of a map key that enters the session key table (SPEC "Nodes and ids") */
export const MAX_KEY_LENGTH = 64
/** session key table capacity when a snapshot has no flag 32 (SPEC "Snapshot") */
export const DEFAULT_MAX_KEYS = 4096
/** deepest nesting of objects and arrays, on both sides; an object or array at the root is level 1 (SPEC "Values") */
export const MAX_DEPTH = 500
/** map compaction: at least this many holes, and more holes than keys (SPEC "Nodes and ids") */
export const COMPACT_MIN_HOLES = 16
/** node ids are below this (an exclusive bound): ids are stored in signed 32-bit columns (SPEC "Snapshot") */
export const NODE_ID_LIMIT = 0x7fffffff
/**
 * Free ids a snapshot may imply (SPEC "Snapshot"): node ids below the highest live id that are not live, and key
 * ids below the end of the last key run that are not live, each at most `max(MIN_FREE_IDS, FREE_IDS_PER_BYTE x
 * snapshot length)`. A decoder reserves memory for them; the encoder refuses to write a snapshot beyond it.
 */
const MIN_FREE_IDS = 1 << 16
const FREE_IDS_PER_BYTE = 1
export const freeIdAllowance = (messageLength: number): number =>
  Math.max(MIN_FREE_IDS, FREE_IDS_PER_BYTE * messageLength)
