# API reference

## `new PatchEncoder(options?)`

- `reset(state, { types? })` starts a session: builds the schema from `state` and returns its snapshot. `types: false` leaves the declared types and strings out (the decoder must then be created with the same `types` and `strings`; the snapshot carries their fingerprint and a decoder with other declarations throws).
- `snapshot(state, { types? })` returns a snapshot for a client that joins later. It does not change the schema and throws if `state` no longer matches it, so pass the state that the encoded patches produced. The first call behaves like `reset`.
- `encode(patch | patch[])` encodes one patch, or several into one message, and applies them to the schema. Supported ops: `add`, `replace`, `remove`; `oldValue` of `replace` and `remove` is encoded too. Paths are JSON Pointers (RFC 6901: they start with `/`, `~0` and `~1` escapes; `-` appends to an array). As in RFC 6902, `replace` and `remove` need an existing target: an array index below the length, a map key or typed prop whose value is not `undefined`. The patch type is `JsonPatch` (`add`, `replace`, `remove`): fast-json-patch's `Operation[]` also allows `move`, `copy` and `test`, so it does not type-check as `encode`'s argument (at run time those ops throw `UNSUPPORTED`).
- [`location(path)`](#direct-object-locations) returns a reusable batch location for an existing object or array.
- `prepareField(path)` resolves an existing scalar slot on a typed object into an opaque handle. It returns `undefined` for an existing dynamic or container slot. A handle belongs to its encoder and follows the original object if its array position shifts. Removing the object or resetting the encoder invalidates the handle.
- `prepareObject(path)` resolves one live typed object. Use its handle with `prepareObjectField(object, key)` to prepare multiple fields by their unescaped names without walking the path again. The empty path selects a typed root. A missing, absent, or container-valued field returns `undefined`. A stale or foreign object handle fails with `BAD_PATH`.
- `encodePrepared(operations)` mixes ordinary patches and `{ field, value }` replacements in input order. Prepared values can be numbers, strings, booleans, or `null`. Use ordinary patches for additions, removals, structured values and old-value capture. The resulting frame uses the same wire format as `encode()`; stale handles fail with `BAD_PATH` and partial failures require a reset.

- `encodeValue(value)` encodes a value without changing the schema. The value is self-contained: its map keys are written in full (never as references into the session key table) and only the declared types and strings apply, so any decoder with the same declarations decodes it, at any point of the session, in another session or without one.
- `stats` gives the number of nodes, free ids, session keys and types.

If `encode` throws after it has changed the schema (for example a `bigint` value, or a bad path in the second op of a batch whose first op was applied), the error has the code of what went wrong and the encoder refuses `snapshot` and `encode` (`POISONED`) until `reset`, so it never drifts from its clients silently; `encodeValue` does not depend on the session and still works. `reset`, `snapshot` and `encode` cannot be called from code that runs during encoding (a `toJSON`, a getter, a Proxy trap) while one of them or `encodeValue` runs on the same encoder (`REENTRANT`); `encodeValue` and other encoders can.

## `new PatchDecoder(options?)`

- `decodeState(snapshot)` returns the state and replaces the client's schema. A snapshot that is cut short or corrupted in its header leaves the previous session intact; one that fails later leaves no session (`decode` throws `POISONED`), and the next snapshot starts clean.
- `decode(message)` returns the patches and applies them to the decoder's schema. Apply them to your state with `applyDecodedPatches(state, decoder.decode(message))`. For patches containing ordinary JSON values, you can also use a JSON Patch library such as fast-json-patch, subject to that library's path restrictions. Before the first snapshot, and after an error in the middle of a message, `decode` throws `POISONED` until the next snapshot.
- `bindState<T>(snapshot)` installs a snapshot and returns the live replica used by direct replay. Treat the replica and its children as read-only outside the decoder. A malformed snapshot header preserves a healthy binding. After a successful bind, use `bindState` for new snapshots on this decoder.
- `applyBound(message, onChange?)` applies a patch frame to that replica in place using the wire parent and slot addresses. After the whole frame succeeds, `onChange(target, key)` runs once per operation in wire order. The target is the changed container, and array keys are numeric. Callbacks see the state after the frame. Treat all targets as read-only. Calls into the same decoder during notification are rejected. Callback errors are rethrown after the remaining notifications and leave the replica usable. A frame that fails after partial replay emits no notifications, poisons the binding, and requires a fresh snapshot. Use a separate ordinary decoder when you need the JSON Patch list.

- `decodeValue(bytes)` decodes bytes written by `encodeValue`, with this decoder's declared `types` and `strings` (not the ones a snapshot brought: declare them on the decoder to decode typed values), whatever the state of its session.
- Every decoding function (also `decodeValue(bytes, options?)` and the `PatchPack` ones) takes a `Uint8Array` (a Node `Buffer` too), an `ArrayBuffer` (what a WebSocket with `binaryType = "arraybuffer"` delivers), a `SharedArrayBuffer` or a `DataView`, also from another realm; an `Int8Array` or `Uint8ClampedArray` is read as its bytes too (the type is `BinaryInput`). Anything else (a string, a `Blob`, a `Uint16Array`, an array of chunks, a detached buffer, a view out of the bounds of a resizable buffer that shrank) throws `MALFORMED`. Input is read without copying; a `Buffer` or another `Uint8Array` subclass is read through a plain `Uint8Array` view of its bytes, so its own methods never run. Decoded binary values are copies (plain `Uint8Array`s with a buffer of their own) and the decoder keeps no reference to its input, so the input's memory can be reused as soon as the call returns.
- `stats` as on the encoder.

`decodeState`, `decode` and `decodeValue` cannot be called on a decoder while one of them runs on it (`REENTRANT`): a setter on `Object.prototype` that a decoded map key's assignment calls (see Values) can call another decoder, not the same one. The value functions `decodeValue(bytes, options?)` and `PatchPack`'s `decode` decode with a decoder of their own when they are called that way while their shared one runs.

## Direct object locations

Call `encoder.location(path)` after `reset()` or `bindState()`. Pass a JSON Pointer to the **container**. The batch takes the field name or index separately.

```ts
import { PatchEncoder } from "patchpack"

const encoder = new PatchEncoder()
const snapshot = encoder.reset({
  players: [{ name: "Alice", position: { x: 0, y: 0 } }],
})
const position = encoder.location("/players/0/position")
const batch = encoder.beginBatch()
batch.replaceAt(position, "x", 12)
batch.replaceAt(position, "y", 7)
const update = batch.finish()
```

- Use `location("")` for the root or `location("/players")` for the array. Escape `/` as `~1` and `~` as `~0` within a key.
- Looking up a scalar, a missing container or a malformed pointer throws `BAD_PATH`. A missing or poisoned session throws `POISONED`.
- Lookup sees the last encoded state. Finish a batch before looking up an object it adds. Repeated lookups of the same live container return the same location, including the one reported by the callback.

### Register locations automatically

Use `encoder.bindState(state, onBind, options?)` to capture a live address during the initial traversal. The same listener receives new containers when later patches add or replace a subtree. Store the location for each occurrence in the projection. Pass the location itself back to the encoder. Its numeric `index` alone cannot distinguish sessions or reused IDs.

```ts
import { PatchEncoder, PatchDecoder, type PatchLocation } from "patchpack"

const encoder = new PatchEncoder({ types: { Player: ["x", "y"] } })
const decoder = new PatchDecoder()
const players = { alice: { x: 1, y: 2 } }
const addresses = new WeakMap<object, PatchLocation>()
const snapshot = encoder.bindState({ players }, (value, location) => {
  addresses.set(value, location)
})
const client = decoder.bindState<{ players: Record<string, { x: number, y: number }> }>(snapshot)
const batch = encoder.beginBatch()
const alice = addresses.get(players.alice)!
const x = alice.fields!["x"]!
batch.replaceAt(alice, x, 12.5)
const bob = { x: 8, y: 9 }
batch.addAt(addresses.get(players)!, "bob", bob)
decoder.applyBound(batch.finish())

// Bob's address was reported while the first batch was encoded.
batch.replaceAt(addresses.get(bob)!, "y", -3)
batch.removeAt(addresses.get(players)!, "alice")
decoder.applyBound(batch.finish())
console.log(client.players["bob"]!.y) // -3
```

- The listener receives `(value, location, parentLocation, key)` in parent-first order. The root has no parent or key. Keys are raw property names or numeric array positions. Primitives, dates and binary values have no addresses. Values converted by `toJSON` bind the serialized containers.
- The example assumes each object occurs once. If an object appears twice, store separate locations by parent and key. Use separate tables for different views. The listener runs synchronously during encoding. Do not mutate the source tree or reenter the encoder. If the callback throws, discard the failed session and its addresses.
- Typed locations expose a frozen `fields` dictionary shared by instances of that type. Use a numeric slot or a raw declared name. Dynamic maps take raw string keys, including slashes and tildes. Arrays take numeric indices and accept `"-"` for append.
- A location follows its object when an array shifts. Deletion or replacement invalidates the entire removed subtree. Reusing the same key or numeric node ID does not revive its handles. A fresh `bindState` or `reset` invalidates all previous locations. Plain `reset` also stops notifications. A join `snapshot` preserves live locations.
- `beginBatch()` returns a reusable queue. Call `addAt(parent, key, value)`, `replaceAt(parent, key, value, oldValue?)`, `removeAt(parent, key, oldValue?)` and `patch(jsonPatch)` in the desired order. `length` counts queued operations and `clear()` discards them. Queueing retains object references until `finish()`, which encodes in order and empties the queue even on error. Use the next batch for addresses created during that flush.
- A failed operation after partial writes poisons the encoder. Reinstall a snapshot to recover. The encoder tracks the wire structure only. Keep the application state current separately for late joiners. Use `decode()` or `applyBound()` on existing clients without changing the protocol.

## Prepared byte pairs

For frequent updates to the same two fields, prepare a list of typed objects once per session. This skips building patch objects and parsing paths on each update. The wire still contains ordinary ordered replacements. Existing clients can use `decode` or `applyBound` without changes.

```ts
import { PatchEncoder, PatchDecoder } from "patchpack"

const encoder = new PatchEncoder({
  types: { World: ["units", "tick"], Unit: ["x", "y"] },
})
const decoder = new PatchDecoder()
const snapshot = encoder.reset({
  units: { a: { x: 0, y: 0 }, b: { x: 0, y: 0 } },
  tick: 0,
})
decoder.decodeState(snapshot)
const layout = {
  paths: ["/units/a", "/units/b"],
  fields: ["x", "y"],
  prefix: "/tick",
} as const
const tx = encoder.prepareBytePairs(layout)
const rx = decoder.prepareBytePairs(layout)

// Allocate once. This example sends one update for object b.
const moves = new Uint32Array(1)
const bytes = new Uint8Array(tx.maxBytes(moves.length))
const output = new Uint32Array(moves.length)
moves[0] = 1 | (200 << 16) | (45 << 24)
const length = tx.encodeInto(moves, bytes, 42)
const count = rx.decodeInto(bytes.subarray(0, length), output)
console.log(rx.prefixValue) // 42
for (let i = 0; i < count; i++) {
  const word = output[i]!
  console.log(layout.paths[word & 65535], (word >>> 16) & 255, word >>> 24)
  // /units/b 200 45
}
```

- Supply 1–65,536 distinct object paths. Both named fields must be present scalars with matching slot positions across objects, in slots 0–14. The empty path selects a typed root.
- Each word holds a local path index and two unsigned bytes. Check coordinates are integers in 0–255 **before** shifting. Bitwise packing discards excess bits. Wire addresses come from the snapshot. The receiver maps them back to its own path indices.
- An optional prefix names a present scalar on a typed object in slots 0–14. If configured, pass an integer from 0 through 268,435,455 on every call. It comes first, followed by both fields for each input word in order, including repeated indices.
- Use `tx.encode(moves, tick)` for a stable message. With `encodeInto`, reserve at least `maxBytes(count)` and send only the returned length. Wait for the transport to finish reading before reusing storage. Keep byte and word buffers separate.
- `decodeInto` requires an unbound decoder. It returns a word count and leaves application state untouched. Read only that many words. On failure discard partial output. The last successful prefix remains available.
- Use `encodePrepared` or `encode` and ordinary `decode` for mixed frames, old values, other numeric ranges and structural edits. A failed pair decode leaves the session available to retry the same frame with `decode`. Prepare both layouts again after a reset, new snapshot or structural change. Stale layouts throw `BAD_PATH`.

### Incremental registration (experimental)

Use `createBytePairs({ fields, prefix? })` when objects frequently enter and leave a stream. Each side registers its own local indexes. Register a new object only after processing the frame that introduces it.

```ts
import { PatchEncoder, PatchDecoder } from "patchpack"

const encoder = new PatchEncoder({ types: { Unit: ["x", "y"] } })
const decoder = new PatchDecoder()
decoder.decodeState(encoder.reset({ units: {} }))
const options = { fields: ["x", "y"] } as const
const tx = encoder.createBytePairs(options)
const rx = decoder.createBytePairs(options)

const join = encoder.encode({ op: "add", path: "/units/a", value: { x: 0, y: 0 } })
decoder.decode(join)
tx.register(0, "/units/a")
rx.register(0, "/units/a")

const packet = tx.encode(Uint32Array.of(0 | (12 << 16) | (7 << 24)))
const result = new Uint32Array(1)
console.log(rx.decodeInto(packet, result)) // 1 pair

tx.unregister(0)
rx.unregister(0)
tx.dispose()
rx.dispose()
```

A registration follows the object across array shifts. Replacing or removing the object invalidates its registration while unrelated objects keep theirs. Register replacements again even when the path stays the same. Recreate the registry after a session reset, a new snapshot or an invalidated prefix. Call `dispose()` when finished.

## `applyDecodedPatches(state, patches)`

Apply patches from `decode` to the state returned by `decodeState`. The function updates the state in place in patch order and uses the decoded values directly. An `add` or `replace` with `undefined` removes the target property from an object and keeps an `undefined` item in an array. This also handles values that normalize to `undefined`, including a `toJSON` result. A path that cannot be applied throws `BAD_PATH`. Earlier operations in the batch have already taken effect.

## `encodeValue(value, options?)`, `decodeValue(bytes, options?)`

Encode a single value without a session. Both take `{ types?, strings? }` (`ValueOptions`); pass the same options object every time, since a codec is kept per options object. An options object is read once, at its first use by either function: its encoder and decoder share the types and strings read then, and a later change to the object (or to its `types` and `strings`) is not seen; pass a new options object instead.

## Options

`EncoderOptions` (all), `DecoderOptions` (`types`, `strings`, `codegen`), `ValueOptions` (`types`, `strings`):

| option | default | |
|---|---|---|
| `types` | `{}` | Declared types: `{ Name: ["prop", ...] }` or `{ Key: Class }`: a class type is named after the class (`Class.name`, which must be a string), not the key, and its props are the own properties of `new Class()` called without arguments. A class instance gets its class; other objects get the first type that has all their keys; everything else is a map. The decoder receives the types with the snapshot unless it is sent with `types: false`. |
| `strings` | `[]` | Declared string values (for example statuses), encoded as an index. Lone surrogates in declarations become U+FFFD. The decoder receives the declarations with the types, and `types: false` omits them. |
| `maxKeys` | `4096` | Encoder only: size of the session key table (`0` turns it off); the decoder takes it from the snapshot. |
| `maxArrayLength` | `2 ** 28` | Encoder only: longest array accepted, also when an `add` makes an array longer. The decoder is bounded by the size of the message. |
| `sessionCheck` | `false` | Encoder only: every patch message starts with one byte of the session epoch, so a decoder that missed a `reset` snapshot throws `OUT_OF_SYNC` instead of applying the new session's patches to the old schema. Each encoder starts at a random epoch, so this also catches about 255 of 256 mix-ups between encoders (a restarted server). |
| `codegen` | `"auto"` | `true`, `false` or `"auto"`: generated per-type functions (`new Function`) for types used more than a few times (types of more than 64 props stay interpreted, and so do the types a snapshot brings whose props are longer than 2 048 characters as JSON; the types a snapshot brings generate at most 32 functions and all snapshots of the process together 256, the declared types of a codec 256, the process at most 1 024). `"auto"` falls back where they are blocked (CSP without `unsafe-eval`, `--disallow-code-generation-from-strings`); `true` there throws `INVALID_OPTION`; pass `false` to avoid a CSP report. |

Options are an object (or left out) with only the names above (`ValueOptions`: `types` and `strings`; `{ types }` for `reset` and `snapshot`): a misspelled name throws `INVALID_OPTION` instead of being ignored. Only its own enumerable properties are read and checked (as object spread copies them); inherited ones are ignored, also in the `types` object, whose own enumerable keys are the types. Each option, each item of `strings` and each prop name of a type is read once: the arrays are copied, then checked (a hole is not a string). `types` and `strings` are an object and an array (`null` throws), counts integers from 0 to 2^32 - 1, `sessionCheck` and the `types` of `reset` / `snapshot` booleans, and a class type a constructor callable without arguments whose `name` is a string; anything else throws `INVALID_OPTION`.

## Values

- **What is encoded**: JSON values plus `undefined` (dropped from objects, kept in arrays; functions and symbols are `undefined` too), `Date` (also invalid dates) and binary (`Uint8Array`, other typed arrays, `DataView`, `ArrayBuffer` and `SharedArrayBuffer`, decoded as `Uint8Array`). `Date` and binary values are recognized by what they are, also from another realm (an iframe, `vm`), not by their prototype: an object that only inherits from `Date.prototype` or a binary prototype, and a binary value whose buffer is detached (or a view out of its bounds), throw `UNSUPPORTED`; a real `Date` whose prototype was changed to `Object.prototype` or `null` is a plain object, encoded as `{}` (as `JSON.stringify` writes it). Numbers keep their exact value (`-0` becomes `0`). Strings with lone surrogates are written with U+FFFD in their place; a map key with a lone surrogate throws.
- **`toJSON`**: an object with a `toJSON` method (a class instance too, even of a declared class) is encoded as what `toJSON()` returns, as `JSON.stringify` does, when the method is an enumerable own property or inherited from a prototype other than `Object.prototype` (on instances of a declared class whose constructor creates a `toJSON` property, also a non-enumerable one); `Date` and binary values are kept as they are. Unlike `JSON.stringify`, any other non-enumerable own `toJSON` and a `toJSON` on `Object.prototype` (of any realm) are not called: the object is encoded by its keys (typed when its class or its keys give it a type), as it is when its `toJSON` is not a function (an own `toJSON: null` over an inherited method, or a getter that gives no function). Whether a class's prototype has a `toJSON` method is decided once per encoder, at its first instance: a method added to a prototype later is not called by an encoder that already encoded an instance (a new encoder calls it), an instance of a prototype whose method was removed is encoded by its keys, and a `toJSON` getter on a prototype is read on each instance (a `toJSON` that only a Proxy prototype's `get` trap gives is asked for once per encoder with the prototype as the receiver, then on each instance; what the trap throws propagates).
- **Keys and typed props**: an object's keys are its enumerable keys as `for…in` lists them, which are its own keys as in JSON unless its prototype chain has enumerable properties (those are encoded too). A typed prop is encoded when `for…in` lists it, so a getter or method of a class prototype named like a prop that the object lacks is not encoded (as by `JSON.stringify`); on an object whose prototype is `Object.prototype` or `null`, typed props are read by property access, so a non-enumerable property by a prop's name is read there too. A map value or typed prop that is `undefined` (or a function or symbol) is absent, as in JSON: `replace` and `remove` need a present one, and `snapshot` accepts such a key that the schema does not have.
- **Decoded objects** get their keys as own properties, as `JSON.parse` makes them: a key named `__proto__` does not change the prototype, and keys such as `toString` or `constructor` work with a frozen `Object.prototype` (`node --frozen-intrinsics`, SES `lockdown()`), also in a bundle that is not strict mode, and with `get` or `set` added to `Object.prototype`. Typed props are own properties whatever `Object.prototype` has. A map key named like an accessor that was added to `Object.prototype` is assigned as `obj[key] = value` assigns it: the accessor gets the value (the typed objects decoded after it still get own props when its setter changes `Object.prototype`), and what its setter throws propagates from the decoding call as it is, like any error in the middle of a message (except from a setter that makes its key a read-only property of `Object.prototype` before it throws: that is taken for a read-only key, which is defined as an own property, and the error is dropped). An array item at an index that has an accessor on `Array.prototype` or `Object.prototype` is added as `push` adds it (a setter there that changes `Object.prototype` is not supported: typed objects of the same call may then get a prop by assignment).
- **Limits**: objects and arrays nest at most 500 levels deep.

## Errors

Every error is a `PatchpackError` with a `code`. Check `err.code` rather than `instanceof PatchpackError`: when both the CommonJS and the ESM build of patchpack are loaded in one process (the dual package hazard), each has its own class.

| code | meaning |
|---|---|
| `MALFORMED` | The bytes are not a valid message (cut short, corrupted, or not from patchpack), or the input is not bytes at all (see the decoder's input types). |
| `OUT_OF_SYNC` | The message or state does not match the schema: another session, a client that missed a message, other declared types or strings, a snapshot state that diverged from the encoded patches. Request a new snapshot or pass the right state. |
| `BAD_PATH` | A patch path that does not exist, or an op the path does not allow. That op was not applied; in a batch, the ops before it were, and the encoder is then poisoned. |
| `POISONED` | An earlier error left the codec half-updated, or there is no session yet (`encode` before `reset`, `decode` before a snapshot): `reset` the encoder, send the decoder a snapshot. Values (`encodeValue`, `decodeValue`) do not depend on the session and are never refused. |
| `LIMIT` | A size or nesting limit was exceeded (also a decoded string longer than the JavaScript engine allows, a snapshot whose strings and map keys together are longer than that, and a message or a decoded binary value larger than the engine can allocate). |
| `INVALID_OPTION` | An option (of a constructor, `reset`, `snapshot` or the value functions) is invalid or has an unknown name. |
| `UNSUPPORTED` | A value or op that cannot be encoded: `bigint`, a lone-surrogate map key, a detached buffer (or a view out of its bounds), an object that only inherits from `Date` or a binary type, an object changed while it was encoded (a getter or `toJSON` that adds or deletes keys), a patch that is not an object, `move`. |
| `REENTRANT` | `reset`, `snapshot` or `encode` was called from code that runs during encoding (a `toJSON`, a getter, a Proxy trap) while one of them or `encodeValue` runs on the same encoder, or `decodeState`, `decode` or `decodeValue` from a setter on `Object.prototype` while one of them runs on the same decoder. |

## Notes

- Small patch messages and values are views into shared 64 KB buffers. They can be kept or sent as views without copying. For a transfer list, transfer `bytes.slice().buffer` to keep other messages sharing the original buffer usable. A snapshot or a message larger than a chunk has its own exact-size buffer.
- Strings decoded from a snapshot share the snapshot's string data until they are released.
- A late-join snapshot fails with `LIMIT` when the schema has more than 65 536 free node ids below a live one and more than the snapshot has bytes (the state once held that many more nodes than now, and a node created after them is still live), or as many free key-table ids (with a `maxKeys` above 65 536); `reset` then starts a compact session. Free ids above the highest live node cost nothing.
- `PatchPack` (the 0.4 class) is still exported as a deprecated wrapper: its first `encodeState` call is `reset`, later calls are `snapshot`, or `reset` when the state no longer matches the session (as 0.4 updated its schema; clients must then decode that snapshot); `encodeState(state, includeTypes, false)` throws instead. `new PatchPack(types)` throws `INVALID_OPTION` for a type that is neither an array of names nor a class constructible without arguments; names and props (a prop declared twice, a lone surrogate) are checked at the first call that encodes or decodes, so those throw there, not in the constructor.
