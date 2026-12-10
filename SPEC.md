# patchpack wire format (v2)

All multi-byte integers are unsigned LEB128 varints (7 bits per byte, low group first), canonical and below 2^53: at most 8 bytes, the last byte is not 0 (except in the one-byte varint 0), and an 8th byte is below `0x10`; a decoder rejects any other. Floats are IEEE 754 little-endian. A message is one `Uint8Array`: a snapshot (first byte `0xF0`) or a patch message.

## Values

| byte | value | payload |
|---|---|---|
| `0x00`-`0x7F` | int 0..127 | |
| `0x80`-`0x9F` | string of 0..31 UTF-16 units | inline: UTF-8 bytes; pooled: none |
| `0xA0`-`0xAF` | typed object, type 0..15 | one value per prop, in declaration order |
| `0xB0`-`0xBF` | array of 0..15 items | items |
| `0xC0` | null | |
| `0xC1` | undefined / absent | a typed prop or map value `0xC1` is not assigned |
| `0xC2` / `0xC3` | false / true | |
| `0xC4` | string | varint length (inline: UTF-8 bytes, then the bytes; pooled: UTF-16 units) |
| `0xC5` | uint ≥ 128 | varint (< 2^53) |
| `0xC6` | negative int ≤ -33 | varint n, value = -n - 1 |
| `0xC7` | float32 | 4 bytes; only when exact |
| `0xC8` | float64 | 8 bytes |
| `0xC9` | typed object, type ≥ 16 | varint type, then props |
| `0xCA` | array of ≥ 16 items | varint length, then items |
| `0xCB` | map of ≥ 16 slots | varint slot count, then entries |
| `0xCC` | Date | float64 milliseconds (NaN = invalid date) |
| `0xCD` | binary | varint length, bytes |
| `0xCE` | declared string | varint index into the declared strings |
| `0xCF` | reserved | |
| `0xD0`-`0xDF` | map of 0..15 slots | entries |
| `0xE0`-`0xFF` | int -32..-1 | |

`-0` is written as `0`. An encoder writes every value with the shortest tag that holds it; a decoder also accepts a longer one (`c5 05` is 5, `ca 03 …` an array of 3 items, a float64 that a float32 holds): the value and the node ids are the same. In values, lone surrogates are written as U+FFFD, which keeps the UTF-16 length; a map key, a type name or a prop name with a lone surrogate is rejected by the encoder (U+FFFD would merge distinct keys). Inline strings are UTF-8; a decoder turns invalid UTF-8 into U+FFFD exactly as the WHATWG decoder (`TextDecoder`) does, one per maximal invalid subpart.

Map entry: key token, then the value. Key token (varint k):

- `0`: a hole (snapshots only), no value follows;
- odd: key-table entry `(k - 1) / 2`;
- even: a literal key of `k / 2 - 1` UTF-8 bytes (inline) or UTF-16 units (pooled), then the bytes (inline only).

Objects and arrays may nest at most 500 levels deep (an object or array at the root is level 1); both sides reject deeper values.

## Nodes and ids

Every object and array of the state is a node with an integer id below 2^31 - 1. Ids are assigned in pre-order (typed props in declaration order, map slots in slot order, array items by index), always taking the lowest free id, so both sides compute the same ids from the same values. A value that replaces or removes a subtree frees its ids first.

A typed prop or a map value that is undefined (`0xC1`) is absent, as in JSON: the map keeps its slot, but the key is not in the decoded object. `add` sets a typed prop or an existing map slot whether or not its value is present; `replace` and `remove` need it present, and `remove` makes a typed prop absent.

Map slots: a new key appends a slot; a remove leaves a hole; after a remove, a map with at least 16 holes that are more than half of its slots is compacted (holes dropped, order kept). A literal key of at most 64 UTF-16 units enters the session key table (lowest free id) while it holds fewer than `maxKeys` entries, in patch values and in reset snapshots (flag 64); an entry is freed when no slot refers to it.

## Patch message

`[epoch]` then a sequence of ops up to the end of the message. The epoch byte (the low 8 bits of the session epoch) is there only when the session's snapshot has flag 256; a decoder rejects a message whose epoch byte differs from its session's. An encoder's first session epoch is a random byte + 1, and every reset adds 1, skipping an epoch whose low byte is `0xF0` (the next one is used), so that no patch message starts with the snapshot tag; the sessions of two encoders (a restarted server) have different epoch bytes with probability about 255/256.

Op byte: `code << 5 | SAME_PARENT (0x10) | index (0..15)`.

| code | op |
|---|---|
| 0 | add: array insert at index (index = length appends), typed prop, existing map slot |
| 1 | replace |
| 2 | remove |
| 3 | add a new map key (index 0); the slot is appended |
| 4 | replace + oldValue |
| 5 | remove + oldValue |
| 6 | reserved |
| 7 | reserved (`0xF0` = snapshot) |

Then: the parent node id (varint, omitted with SAME_PARENT: same parent as the previous op; the first op of a message has no previous op), `varint(index - 15)` when the index bits are 15, the key token (code 3), the value (codes 0, 1, 3, 4; node mode, inline strings) and the oldValue (codes 4, 5; no nodes, key-table references are read only). `replace` and `remove` need an existing target: an array index below the length, a map slot that holds a key and a present value, a present typed prop.

Both sides apply an op in the same order. `remove`: free the subtree at the position; remove the array item, or remove the map key and compact the map, or mark the typed prop absent; then read the oldValue. `add` / `replace`: free the subtree at the position (an array `add` inserts a position instead); read the value, creating its nodes; then read the oldValue. Code 3: append the slot (its key enters the key table first), then read the value.

## Value message

What `encodeValue` writes: one value and nothing after it (a decoder rejects trailing bytes). A value is self-contained, so it decodes the same at any point of a session, in another session or without one: no node ids, strings inline, and every map key a literal (even token); a decoder rejects a key-table reference (odd token) in a value. Typed objects and declared strings index the declared `types` and `strings`, which both sides fix up front: a decoder reads a value with its own declarations, not with those a snapshot sent. (An oldValue in a patch message is read the same way, except that its keys may be key-table references: it has a place in the session.)

## Snapshot

```
0xF0, flags (varint)
[flags & (8|16)]   varint body length
[flags & 8 and 16] varint trailer length
[flags & 128]      fingerprint: 4 bytes, little-endian
[flags & 256]      varint session epoch
[flags & 1]        types: varint T; per type: name (string), varint P, P prop names (strings)
[flags & 2]        declared strings: varint S, S strings
[flags & 32]       varint maxKeys (default 4096)
[flags & 4]        key table: varint K; varint R; R × (varint gap, varint length); K strings in id order
body               the root value (pooled strings when flag 16)
[flags & 8]        trailer: varint nextId; varint R; R × (zigzag start delta, varint length) of the node ids in pre-order
[flags & 16]       pool: UTF-8 bytes of the body strings, in order
```

Flags (a decoder rejects any other bit):

| flag | meaning |
|---|---|
| 1 | type table |
| 2 | declared strings |
| 4 | key table (late-join snapshots) |
| 8 | explicit node ids; without it the ids are 0..N-1 in pre-order |
| 16 | string pool |
| 32 | maxKeys differs from 4096 |
| 64 | literal keys in the body enter the key table, as in patch values (reset snapshots) |
| 128 | fingerprint of the declared types and strings, sent instead of them (`types: false`) |
| 256 | session epoch; every patch message of the session starts with its low byte |

Header strings are inline. Without flags 1, 2 and 128 the session has no declared types or strings. With flag 128 the decoder uses its own declarations and rejects the snapshot unless their fingerprint matches: 32-bit FNV-1a (offset basis `0x811C9DC5`, prime `0x01000193`) over `varint T; per type: varint P, P prop names; varint S, S strings` (strings inline, type names left out).

Key table runs are ascending: a run starts `gap` ids after the end of the previous one (the first after 0), every run is non-empty (a run of length 0 is rejected), and every id is below maxKeys. Node id runs follow the pre-order of the body: a start delta is relative to the end of the previous run, zigzag-encoded (`2d` for d ≥ 0, `-2d - 1` for d < 0); every run is non-empty, its ids below 2^31 - 1 and below `nextId`. The encoder writes `nextId` = the highest live id + 1: the ids above it are free on both sides, and lowest-free allocation gives the same ids whatever the decoder's `nextId` is, so a decoder accepts a larger one (its ids are free too).

Free ids: a decoder rejects a snapshot whose ids leave more free ids than `max(2^16, snapshot length)`, counted separately as `nextId - live nodes` and `end of the last key run - K`; the encoder refuses to write one (`LIMIT`: the schema once held far more nodes or keys than now, and nodes created later are still live; `reset` starts a compact session). A decoder reserves about 80 bytes per free node id (node table columns and the free-id heap), so a snapshot costs it at most about 5 MB plus 80 bytes per snapshot byte for free ids. Live nodes take at least one body byte each. A decoder keeps about 70 to 80 bytes of schema per live node (node table columns and the child slot in its parent; the columns grow by doubling), and a map with keys adds its slot table (about 400 bytes up to 16 slots; a map without keys has none). With the decoded state, a snapshot of empty objects or arrays (1 byte each) costs a decoder about 140 bytes per snapshot byte, and one of maps with one key (3 bytes each, the most per byte) about 210. None of it outlives the decoder, except the code generated for the types of type tables (`codegen`), which a process keeps: for the tables of all snapshots together at most 256 functions, for types of at most 64 props that are at most 2 048 characters long as JSON (`JSON.stringify(props)`, which the code and its cache key hold): at most about 22 MB (measured on Node 26 with 256 functions of 64 props, optimized by V8).
