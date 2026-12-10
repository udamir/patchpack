// Limits and tuning constants that are not part of the wire format (the wire rules are in codec/tags.ts).

/** default longest array (`maxArrayLength`) */
export const DEFAULT_MAX_ARRAY_LENGTH = 2 ** 28
/** options that are counts must be integers below this */
export const MAX_OPTION_VALUE = 2 ** 32

/** most declared types: a type index must fit the node table's 16-bit type column */
export const MAX_TYPES = 65536

/** size of the shared patch-message chunks; a larger message gets an exact-size buffer of its own */
export const CHUNK = 65536
/** chunk writers kept per nesting level of encode calls (from a toJSON); deeper levels allocate per call */
export const RETAINED_LEVELS = 4
/** a private (snapshot) writer larger than this is released after use */
export const MAX_RETAINED_WRITER = 1 << 22

/** a map slot is looked up by linear scan up to this many slots, then through a Map (server only) */
export const SCAN_SLOTS = 8
/** types with more props than this are looked up through a Map when resolving paths */
export const SCAN_PROPS = 16
/** shape trie nodes of the type resolution cache */
export const MAX_SHAPES = 4096

/**
 * types with more props are not compiled: the generated decode keeps one local per prop, and its frame times the
 * nesting depth (up to MAX_DEPTH) must fit the stack
 */
export const MAX_COMPILED_PROPS = 64
/**
 * a type of a table sent by a peer whose props are longer than this as JSON (`JSON.stringify(props)`, as the generated
 * code and its cache key hold them) is not compiled: they keep the names for the life of the process
 */
export const MAX_COMPILED_PEER_JSON = 2048
/** a type's functions are generated after this many interpreted uses (one-off types never pay for codegen) */
export const COMPILE_AFTER = 8
/** generated functions shared process-wide */
export const MAX_CACHED = 1024
/** of which one declared type table (the `types` option of one codec) may add at most */
export const MAX_CACHED_PER_TABLE = 256
/** of which one type table sent by a peer (a snapshot's types) may add at most */
export const MAX_CACHED_PER_PEER_TABLE = 32
/** of which all the type tables sent by peers, over the life of the process, may add at most */
export const MAX_CACHED_FOR_PEERS = 256

/** UTF-16 units up to which strings are converted by JS loops instead of TextEncoder / TextDecoder */
export const SHORT_ENCODE = 64
export const SHORT_DECODE = 16
