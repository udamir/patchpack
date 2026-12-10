# PatchPack
<img alt="npm" src="https://img.shields.io/npm/v/patchpack"> <img alt="npm type definitions" src="https://img.shields.io/npm/types/patchpack"> <img alt="GitHub" src="https://img.shields.io/npm/l/patchpack">

A binary serializer for a state object and the JSON Patches (RFC 6902) that change it. The server encodes the state once per client and then each patch as a few bytes; the client decodes them back into the state and the same JSON patches. It fits observable state and WebSockets well.

- The server and the client keep a mirrored schema of the state, so a patch names its target by a small node id instead of a path, and objects of declared types are written without keys.
- Map keys repeated within a session are sent once.
- No runtime dependencies; works in Node.js 22+ and browsers (ESM and CommonJS). The code needs ES2020; the types need TypeScript 5.7 or newer.

Originally it was part of [mosx](https://github.com/udamir/mosx) framework, but then it moved to separate package.

## Installation

```
npm install patchpack
```

## Browser

A script-tag build exposes the global `patchpack`:
```html
<script src="https://cdn.jsdelivr.net/npm/patchpack@0.5.0/browser/patchpack.min.js"></script>
```

## Example

```ts
/** Server side */
import { PatchEncoder } from "patchpack"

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

// declared types: objects that fit a type are written without keys
const encoder = new PatchEncoder({
  types: {
    State: ["clients", "objects", "foo"],
    Client: ["name", "info"],
    Object: ["id", "name", "foo"],
    Foo: ["baz"],
  },
})

// start the session: builds the schema and returns the snapshot (types included)
const snapshot = encoder.reset(state)
console.log(snapshot.length, JSON.stringify(state).length)
// 122 155

// a snapshot for a client that declares the same types itself (a 4-byte fingerprint instead of the types)
console.log(encoder.snapshot(state, { types: false }).length)
// 58

// a patch is encoded against the schema (and applied to it)
const patch1 = { op: "add", path: "/clients/3", value: { name: "FooBaz", info: "test" } } as const
const message1 = encoder.encode(patch1)
console.log(message1.length, JSON.stringify(patch1).length)
// 17 72

const patch2 = { op: "replace", path: "/foo/baz", value: true } as const
const message2 = encoder.encode(patch2)
console.log(message2.length, JSON.stringify(patch2).length)
// 3 47

// several patches in one message
const message3 = encoder.encode([
  { op: "replace", path: "/objects/0/name", value: "Bar" },
  { op: "remove", path: "/clients/1" },
])
console.log(message3.length)
// 8

/** Client side */
import { PatchDecoder } from "patchpack"

const decoder = new PatchDecoder()

decoder.decodeState(snapshot)
// {
//   clients: { '1': { name: 'Foo' }, '2': { name: 'Baz', info: 'FooBaz' } },
//   objects: [ { id: 1, name: 'Foo' }, { id: 2, name: 'Foo', foo: 'Baz' } ],
//   foo: { baz: false }
// }

decoder.decode(message1)
// [ { op: 'add', path: '/clients/3', value: { name: 'FooBaz', info: 'test' } } ]

decoder.decode(message2)
// [ { op: 'replace', path: '/foo/baz', value: true } ]

decoder.decode(message3)
// [ { op: 'replace', path: '/objects/0/name', value: 'Bar' }, { op: 'remove', path: '/clients/1' } ]
```

## API

### `new PatchEncoder(options?)`

- `reset(state, { types? })` starts a session: builds the schema from `state` and returns its snapshot. `types: false` leaves the declared types and strings out (the decoder must then be created with the same `types` and `strings`; the snapshot carries their fingerprint and a decoder with other declarations throws).
- `snapshot(state, { types? })` returns a snapshot for a client that joins later. It does not change the schema and throws if `state` no longer matches it, so pass the state that the encoded patches produced. The first call behaves like `reset`.
- `encode(patch | patch[])` encodes one patch, or several into one message, and applies them to the schema. Supported ops: `add`, `replace`, `remove`; `oldValue` of `replace` and `remove` is encoded too. Paths are JSON Pointers (RFC 6901: they start with `/`, `~0` and `~1` escapes; `-` appends to an array). As in RFC 6902, `replace` and `remove` need an existing target: an array index below the length, a map key or typed prop whose value is not `undefined`. The patch type is `JsonPatch` (`add`, `replace`, `remove`): fast-json-patch's `Operation[]` also allows `move`, `copy` and `test`, so it does not type-check as `encode`'s argument (at run time those ops throw `UNSUPPORTED`).
- `encodeValue(value)` encodes a value without changing the schema. The value is self-contained: its map keys are written in full (never as references into the session key table) and only the declared types and strings apply, so any decoder with the same declarations decodes it, at any point of the session, in another session or without one.
- `stats` gives the number of nodes, free ids, session keys and types.

If `encode` throws after it has changed the schema (for example a `bigint` value, or a bad path in the second op of a batch whose first op was applied), the error has the code of what went wrong and the encoder refuses `snapshot` and `encode` (`POISONED`) until `reset`, so it never drifts from its clients silently; `encodeValue` does not depend on the session and still works. `reset`, `snapshot` and `encode` cannot be called from code that runs during encoding (a `toJSON`, a getter, a Proxy trap) while one of them or `encodeValue` runs on the same encoder (`REENTRANT`); `encodeValue` and other encoders can.

### `new PatchDecoder(options?)`

- `decodeState(snapshot)` returns the state and replaces the client's schema. A snapshot that is cut short or corrupted in its header leaves the previous session intact; one that fails later leaves no session (`decode` throws `POISONED`), and the next snapshot starts clean.
- `decode(message)` returns the JSON patches of a message and applies them to the schema (not to your state object: apply them with any JSON Patch library, for example `applyPatch` of fast-json-patch). Before the first snapshot, and after an error in the middle of a message, `decode` throws `POISONED` until the next snapshot.
- `decodeValue(bytes)` decodes bytes written by `encodeValue`, with this decoder's declared `types` and `strings` (not the ones a snapshot brought: declare them on the decoder to decode typed values), whatever the state of its session.
- Every decoding function (also `decodeValue(bytes, options?)` and the `PatchPack` ones) takes a `Uint8Array` (a Node `Buffer` too), an `ArrayBuffer` (what a WebSocket with `binaryType = "arraybuffer"` delivers), a `SharedArrayBuffer` or a `DataView`, also from another realm; an `Int8Array` or `Uint8ClampedArray` is read as its bytes too (the type is `BinaryInput`). Anything else (a string, a `Blob`, a `Uint16Array`, an array of chunks, a detached buffer, a view out of the bounds of a resizable buffer that shrank) throws `MALFORMED`. Input is read without copying; a `Buffer` or another `Uint8Array` subclass is read through a plain `Uint8Array` view of its bytes, so its own methods never run. Decoded binary values are copies (plain `Uint8Array`s with a buffer of their own) and the decoder keeps no reference to its input, so the input's memory can be reused as soon as the call returns.
- `stats` as on the encoder.

`decodeState`, `decode` and `decodeValue` cannot be called on a decoder while one of them runs on it (`REENTRANT`): a setter on `Object.prototype` that a decoded map key's assignment calls (see Values) can call another decoder, not the same one. The value functions `decodeValue(bytes, options?)` and `PatchPack`'s `decode` decode with a decoder of their own when they are called that way while their shared one runs.

### `encodeValue(value, options?)`, `decodeValue(bytes, options?)`

Encode a single value without a session. Both take `{ types?, strings? }` (`ValueOptions`); pass the same options object every time, since a codec is kept per options object. An options object is read once, at its first use by either function: its encoder and decoder share the types and strings read then, and a later change to the object (or to its `types` and `strings`) is not seen; pass a new options object instead.

### Options

`EncoderOptions` (all), `DecoderOptions` (`types`, `strings`, `codegen`), `ValueOptions` (`types`, `strings`):

| option | default | |
|---|---|---|
| `types` | `{}` | Declared types: `{ Name: ["prop", ...] }` or `{ Key: Class }`: a class type is named after the class (`Class.name`, which must be a string), not the key, and its props are the own properties of `new Class()` called without arguments. A class instance gets its class; other objects get the first type that has all their keys; everything else is a map. The decoder receives the types with the snapshot unless it is sent with `types: false`. |
| `strings` | `[]` | Declared string values (for example statuses), encoded as an index. The decoder receives them with the types; `types: false` leaves them out too. |
| `maxKeys` | `4096` | Encoder only: size of the session key table (`0` turns it off); the decoder takes it from the snapshot. |
| `maxArrayLength` | `2 ** 28` | Encoder only: longest array accepted, also when an `add` makes an array longer. The decoder is bounded by the size of the message. |
| `sessionCheck` | `false` | Encoder only: every patch message starts with one byte of the session epoch, so a decoder that missed a `reset` snapshot throws `OUT_OF_SYNC` instead of applying the new session's patches to the old schema. Each encoder starts at a random epoch, so this also catches about 255 of 256 mix-ups between encoders (a restarted server). |
| `codegen` | `"auto"` | `true`, `false` or `"auto"`: generated per-type functions (`new Function`) for types used more than a few times (types of more than 64 props stay interpreted, and so do the types a snapshot brings whose props are longer than 2 048 characters as JSON; the types a snapshot brings generate at most 32 functions and all snapshots of the process together 256, the declared types of a codec 256, the process at most 1 024). `"auto"` falls back where they are blocked (CSP without `unsafe-eval`, `--disallow-code-generation-from-strings`); `true` there throws `INVALID_OPTION`; pass `false` to avoid a CSP report. |

Options are an object (or left out) with only the names above (`ValueOptions`: `types` and `strings`; `{ types }` for `reset` and `snapshot`): a misspelled name throws `INVALID_OPTION` instead of being ignored. Only its own enumerable properties are read and checked (as object spread copies them); inherited ones are ignored, also in the `types` object, whose own enumerable keys are the types. Each option, each item of `strings` and each prop name of a type is read once: the arrays are copied, then checked (a hole is not a string). `types` and `strings` are an object and an array (`null` throws), counts integers from 0 to 2^32 - 1, `sessionCheck` and the `types` of `reset` / `snapshot` booleans, and a class type a constructor callable without arguments whose `name` is a string; anything else throws `INVALID_OPTION`.

### Values

- **What is encoded**: JSON values plus `undefined` (dropped from objects, kept in arrays; functions and symbols are `undefined` too), `Date` (also invalid dates) and binary (`Uint8Array`, other typed arrays, `DataView`, `ArrayBuffer` and `SharedArrayBuffer`, decoded as `Uint8Array`). `Date` and binary values are recognized by what they are, also from another realm (an iframe, `vm`), not by their prototype: an object that only inherits from `Date.prototype` or a binary prototype, and a binary value whose buffer is detached (or a view out of its bounds), throw `UNSUPPORTED`; a real `Date` whose prototype was changed to `Object.prototype` or `null` is a plain object, encoded as `{}` (as `JSON.stringify` writes it). Numbers keep their exact value (`-0` becomes `0`). Strings with lone surrogates are written with U+FFFD in their place; a map key with a lone surrogate throws.
- **`toJSON`**: an object with a `toJSON` method (a class instance too, even of a declared class) is encoded as what `toJSON()` returns, as `JSON.stringify` does, when the method is an enumerable own property or inherited from a prototype other than `Object.prototype` (on instances of a declared class whose constructor creates a `toJSON` property, also a non-enumerable one); `Date` and binary values are kept as they are. Unlike `JSON.stringify`, any other non-enumerable own `toJSON` and a `toJSON` on `Object.prototype` (of any realm) are not called: the object is encoded by its keys (typed when its class or its keys give it a type), as it is when its `toJSON` is not a function (an own `toJSON: null` over an inherited method, or a getter that gives no function). Whether a class's prototype has a `toJSON` method is decided once per encoder, at its first instance: a method added to a prototype later is not called by an encoder that already encoded an instance (a new encoder calls it), an instance of a prototype whose method was removed is encoded by its keys, and a `toJSON` getter on a prototype is read on each instance (a `toJSON` that only a Proxy prototype's `get` trap gives is asked for once per encoder with the prototype as the receiver, then on each instance; what the trap throws propagates).
- **Keys and typed props**: an object's keys are its enumerable keys as `for…in` lists them, which are its own keys as in JSON unless its prototype chain has enumerable properties (those are encoded too). A typed prop is encoded when `for…in` lists it, so a getter or method of a class prototype named like a prop that the object lacks is not encoded (as by `JSON.stringify`); on an object whose prototype is `Object.prototype` or `null`, typed props are read by property access, so a non-enumerable property by a prop's name is read there too. A map value or typed prop that is `undefined` (or a function or symbol) is absent, as in JSON: `replace` and `remove` need a present one, and `snapshot` accepts such a key that the schema does not have.
- **Decoded objects** get their keys as own properties, as `JSON.parse` makes them: a key named `__proto__` does not change the prototype, and keys such as `toString` or `constructor` work with a frozen `Object.prototype` (`node --frozen-intrinsics`, SES `lockdown()`), also in a bundle that is not strict mode, and with `get` or `set` added to `Object.prototype`. Typed props are own properties whatever `Object.prototype` has. A map key named like an accessor that was added to `Object.prototype` is assigned as `obj[key] = value` assigns it: the accessor gets the value (the typed objects decoded after it still get own props when its setter changes `Object.prototype`), and what its setter throws propagates from the decoding call as it is, like any error in the middle of a message (except from a setter that makes its key a read-only property of `Object.prototype` before it throws: that is taken for a read-only key, which is defined as an own property, and the error is dropped). An array item at an index that has an accessor on `Array.prototype` or `Object.prototype` is added as `push` adds it (a setter there that changes `Object.prototype` is not supported: typed objects of the same call may then get a prop by assignment).
- **Limits**: objects and arrays nest at most 500 levels deep.

### Errors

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

### Notes

- Patch messages and values are views into shared 64 KB buffers that are never overwritten, so they can be kept or sent later without copying; one that is kept forever keeps its 64 KB buffer alive, and one larger than that gets a buffer of its own size. A snapshot always gets a buffer of its exact size.
- Strings decoded from a snapshot share the snapshot's string data until they are released.
- A late-join snapshot fails with `LIMIT` when the schema has more than 65 536 free node ids below a live one and more than the snapshot has bytes (the state once held that many more nodes than now, and a node created after them is still live), or as many free key-table ids (with a `maxKeys` above 65 536); `reset` then starts a compact session. Free ids above the highest live node cost nothing.
- `PatchPack` (the 0.4 class) is still exported as a deprecated wrapper: its first `encodeState` call is `reset`, later calls are `snapshot`, or `reset` when the state no longer matches the session (as 0.4 updated its schema; clients must then decode that snapshot); `encodeState(state, includeTypes, false)` throws instead. `new PatchPack(types)` throws `INVALID_OPTION` for a type that is neither an array of names nor a class constructible without arguments; names and props (a prop declared twice, a lone surrogate) are checked at the first call that encodes or decodes, so those throw there, not in the constructor.

Benchmarks against other serializers: [bench/RESULTS.md](https://github.com/udamir/patchpack/blob/master/bench/RESULTS.md). Wire format: [SPEC.md](https://github.com/udamir/patchpack/blob/master/SPEC.md).

## License

MIT
