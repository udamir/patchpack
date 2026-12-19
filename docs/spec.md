# PatchPack wire format

PatchPack encodes a document and the JSON Patch operations that change it. A snapshot initializes a session. Subsequent patch messages address locations in that session by node ID and slot instead of sending full JSON Pointer paths. A standalone value can be sent independently of a session.

| Message | Contents | API |
| --- | --- | --- |
| Snapshot | A document and the information needed to decode future patches | `PatchEncoder.reset()` or `.snapshot()` |
| Patch | An ordered sequence of operations against a snapshot or the preceding patch | `PatchEncoder.encode()` |
| Standalone value | One value, without session state | `encodeValue()` |

Transport supplies message boundaries. Each API call produces one byte array. A receiver must install the snapshot and process patches in order.

## Notation

- `uvar` is a canonical unsigned LEB128 integer below 2⁵³. Each byte holds seven data bits, least significant group first. The high bit signals continuation. A varint uses at most eight bytes. The last byte must be nonzero in a multi-byte encoding, and the eighth byte must be below `0x10`.
- `f32` and `f64` are IEEE 754 floats in little-endian order.
- `utf8` is an inline string with a short tag (`0x80`–`0x9F`) or `0xC4` followed by a `uvar` byte count, then the UTF-8 bytes. `0xNN` denotes a hexadecimal byte.

## Value types

The logical types are integers, floats, booleans, null, undefined, strings, binary data, dates, arrays, maps with string keys, and typed objects. A typed object writes values in declared field order. An absent typed field or map value uses `undefined`. Array items can hold `undefined` directly.

### Value formats

The first byte selects the format. Ranges encode a small number, length, or type index in the tag itself.

| First byte | Value | Payload |
| --- | --- | --- |
| `0x00`–`0x7F` | Integers 0 through 127 | — |
| `0x80`–`0x9F` | Short string | Inline UTF-8 or a slice of the snapshot string pool. The tag gives the length in UTF-16 units. |
| `0xA0`–`0xAF` | Typed object with type index 0 through 15 | One value per field in declaration order. |
| `0xB0`–`0xBF` | Array of 0 through 15 items | Item values in order. |
| `0xC0` | Null | — |
| `0xC1` | Undefined | — |
| `0xC2`, `0xC3` | False, true | — |
| `0xC4` | String | Inline format counts UTF-8 bytes with a `uvar`, then writes the bytes. Pooled format counts UTF-16 units with a `uvar`. |
| `0xC5` | Unsigned integer | `uvar` |
| `0xC6` | Negative integer | `uvar n` with value `−n − 1`. |
| `0xC7` | Float | `f32` |
| `0xC8` | Float | `f64` |
| `0xC9` | Typed object | `uvar` type index, then the field values. |
| `0xCA` | Array | `uvar` item count, then the items. |
| `0xCB` | Map | `uvar` slot count, then the entries. |
| `0xCC` | Date | `f64` milliseconds since the Unix epoch. NaN represents an invalid date. |
| `0xCD` | Binary | `uvar` byte count, then the bytes. |
| `0xCE` | Declared string | `uvar` index into the declared strings. |
| `0xCF` | Reserved | — |
| `0xD0`–`0xDF` | Map of 0 through 15 slots | Map entries. |
| `0xE0`–`0xFF` | Integers −32 through −1 | — |

The encoder writes the shortest exact number representation and prefers integers on ties. It writes `-0` as `0` and uses `f32` only when exact. The decoder also accepts longer forms, such as `C5 05` for `5` and `CA 03` followed by three items for a short array.

All strings use UTF-8. Lone surrogates in values and declared strings become U+FFFD, preserving the UTF-16 length. Map keys, type names, and field names with a lone surrogate are rejected. The decoder substitutes U+FFFD for each maximal invalid UTF-8 subpart, following WHATWG decoding.

### Maps and key tokens

A map slot contains a key token followed by a value. The token is a `uvar`.

| Token `k` | Interpretation |
| --- | --- |
| `0` | Empty slot in a snapshot. No value follows. |
| Odd | Session key table entry `(k − 1) / 2`. |
| Positive even | Literal key. Length is `k / 2 − 1` UTF-8 bytes for an inline key or UTF-16 units for a pooled key. Inline bytes follow the token. |

## Standalone values

A standalone message contains exactly one value. Map keys are always literal and strings are inline. A decoder rejects trailing bytes and key table references. Typed objects and declared strings use the decoder's own configured declarations, independent of any snapshot. A patch's `oldValue` uses the same value encoding, with read-only access to the session key table.

For example, `[1, "A", true]` encodes as `B3 01 81 41 C3`.

## Session state

Objects and arrays have node IDs below `2³¹ − 1`. Encoders and decoders visit values in pre-order, traversing typed fields in declaration order, map slots in slot order, and array items by index. Both allocate the lowest free ID. Replacing or removing a subtree frees its IDs before the next value is read.

A new map key appends a slot. Removing it leaves a hole. After a removal, the map drops holes and preserves order if it has at least 16 holes and they occupy more than half of its slots. An absent map value keeps its key's slot but the property is omitted from the decoded object.

Literal keys of at most 64 UTF-16 units enter the session key table in patch values and in reset snapshots with flag `64`, while the table has fewer than `maxKeys` entries. The table defaults to 4096 entries, allocates the lowest free ID and releases a key when no slot refers to it.

## Snapshots

A snapshot begins with `0xF0`. The header fields appear in the following order. A bracketed condition indicates when a field is present.

```text
0xF0  uvar flags
[8 or 16]      uvar body length
[8 and 16]     uvar trailer length
[128]          4-byte little-endian declaration fingerprint
[256]          uvar session epoch
[1]            uvar type count, then (utf8 name, uvar field count, utf8 field names)*
[2]            uvar string count, then utf8 strings
[32]           uvar maxKeys
[4]            uvar key count K, uvar run count R, R × (uvar gap, uvar length), K utf8 keys
body           root value
[8]            uvar nextId, uvar run count R, R × (zigzag start delta, uvar length)
[16]           UTF-8 pool for the body strings and literal keys, in encounter order
```

| Flag | Meaning |
| --- | --- |
| `1` | Embed type declarations. |
| `2` | Embed declared strings. |
| `4` | Embed the session key table. |
| `8` | Include explicit node IDs. Otherwise, IDs are consecutive from zero. |
| `16` | Body strings and literal keys use the string pool. |
| `32` | Override the default key capacity of 4,096. |
| `64` | Intern literal keys while reading the body. |
| `128` | Match preconfigured declarations using a fingerprint. |
| `256` | Include a session epoch. |

The decoder rejects unknown flags. Without flags `1`, `2`, or `128`, the session has no declarations. With flag `128`, the decoder verifies a 32-bit FNV-1a hash of the preconfigured declarations using offset basis `0x811C9DC5` and prime `0x01000193`. The hash input is `uvar` type count, then (`uvar` field count, `utf8` field names) for each type, then `uvar` string count and the `utf8` declared strings. Type names are excluded.

Key-table runs ascend in ID order. A run starts `gap` IDs after the previous run's exclusive end, or after zero for the first run. Node-ID runs describe IDs in body traversal order. Their start is relative to the previous run's exclusive end, encoded as `2d` for nonnegative deltas and `−2d − 1` for negative deltas. Every run has positive length. Key IDs are below `maxKeys` and node IDs are below both `nextId` and `2³¹ − 1`. Encoders write `nextId` as the highest live ID plus one. Decoders can accept a larger `nextId` because higher IDs are free.

## Patch messages

A patch message contains an optional epoch byte and operations through the end of the message. There is no operation count. The epoch byte is present when the snapshot has flag `256`. The encoder starts with a random byte plus one, increments the epoch on each reset, and skips values whose low byte is `0xF0`. The decoder checks that the message byte equals the snapshot epoch's low byte.

```text
operation tag = (code << 5) | SAME_PARENT | index_bits
SAME_PARENT   = 0x10 when sharing the previous operation's parent
index_bits    = index for 0–14, or 15 when a following uvar extends it
```

| Code | Operation | Additional payload |
| --- | --- | --- |
| `0` | Add to a typed field, existing map slot, or array position | Value |
| `1` | Replace | Value |
| `2` | Remove | — |
| `3` | Add a new map key | Key token and value. The index is zero. |
| `4` | Replace with an old value | Value, then old value |
| `5` | Remove with an old value | Old value |
| `6`, `7` | Reserved | `0xF0` marks a snapshot. |

Read the parent ID as a `uvar` after the tag unless `SAME_PARENT` is set. The first operation always gives a parent ID. If the index bits are `15`, read `uvar(index − 15)` next. Then read the additional payload, with inline strings. New values can allocate nodes. Old values do not allocate nodes or change the key table.

`replace` and `remove` require a present typed field, a present map value, or an array index below its length. `add` sets a typed field or map key regardless of whether a value was present. Array `add` inserts an item and can append at the current length. A remove frees its subtree, removes the array item or map slot, or clears the typed field, then reads any old value. Add and replace free the existing subtree first, except for array insertion. A new map key is added to the slot and key tables before the new value is read.

The public API uses JSON Pointer paths beginning with `/`, with `~0` for `~` and `~1` for `/`. Replace the root by starting a new snapshot session.

### Example session

With session checking disabled, a reset snapshot of `{ "hp": 7 }` encodes as `F0 50 03 D1 06 07 68 70`. The flags are `16 + 64`. The body is a map with one slot (`D1`), a key of two UTF-16 units (`06`), and the integer `7`. The pool contains the UTF-8 bytes `68 70` for `hp`.

The patch `{ "op": "replace", "path": "/hp", "value": 8 }` encodes as `20 00 08`. The tag selects replace at slot zero, the next byte gives parent ID zero, and the final byte is the new value.

## Implementation limits

- Objects and arrays may nest at most 500 levels deep. A container at the root counts as level one.
- A snapshot may imply at most `max(65536, snapshot byte length)` free IDs, counted separately for nodes and keys. Free node IDs are `nextId − live nodes`. Free key IDs are the end of the final key run minus the live key count. The encoder and decoder reject a snapshot that exceeds either bound. Starting a new session compacts the IDs.
- The JavaScript decoder limits its generated readers for wire declarations to 256 cached functions across incoming snapshots. It generates them only for types with at most 64 fields and a JSON-encoded field list of at most 2,048 characters. These cache limits affect the implementation, independent of the wire format.
