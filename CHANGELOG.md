# Changelog

## 0.5.0

### Highlights

- **New API: `PatchEncoder` and `PatchDecoder`.** The server keeps a mirrored schema of the state (node ids, map slots, a session key table) and encodes each JSON Patch as a few bytes against it; the client decodes snapshots and patch messages back into the state and the same JSON Patches. Several patches can go into one message.
- **New wire format.** Smaller snapshots and patches than 0.4 (see Performance); not compatible with 0.4: server and clients must upgrade together.
- **Much faster.** Compared with 0.4.2 on a typed chat state (50 users, 1 000 messages): a snapshot encodes about 11× faster and decodes about 4.9× faster, a primitive patch encodes about 15× and decodes about 4× faster; snapshots are about 8% and patches about 13% smaller (see Performance).
- **No runtime dependencies**, ESM and CommonJS entry points, typed errors (`PatchpackError` with a `code`).

### Breaking changes

- The wire format is new: bytes written by 0.4 cannot be decoded by 0.5 and the other way round. Upgrade the server and its clients together.
- `PatchPack` is deprecated and kept as a thin wrapper: its first `encodeState` starts a session, later calls are snapshots for joining clients. Move to `PatchEncoder` (`reset`, `snapshot`, `encode`) and `PatchDecoder` (`decodeState`, `decode`).
- `PatchPack.encodeState(state)` of a state that no longer matches the session (0.4 added the new nodes to its schema) now starts a new session: every client must decode the snapshot it returns before the patches that follow. `encodeState(state, includeTypes, false)` throws `OUT_OF_SYNC` instead. `decodePatch` still returns the JSON Patch without applying it to any state.
- The `PatchPack.schema` property is removed.
- `PatchPack.encodeState` / `encodePatch` / `encode` return `Uint8Array` instead of `Buffer`. Wrap with `Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)` where a `Buffer` is needed.
- The static `PatchPack.decode` returns binary values as `Uint8Array` (0.4.2 returned a `Buffer`, through notepack.io); wrap them the same way where a `Buffer` is needed.
- Every encoding function returns `Uint8Array<ArrayBuffer>`, so the result type-checks as a `BufferSource` (`ws.send(msg)`, `new Blob([msg])`, a `fetch` body, `crypto.subtle`). The generic `Uint8Array` needs TypeScript 5.7 or newer: an older TypeScript reports errors in the declarations (`Type 'Uint8Array' is not generic`), or with `skipLibCheck` types the results as `any`; upgrade TypeScript.
- Patches are typed `JsonPatch`, a union narrowed by `op` (`AddPatch | ReplacePatch | RemovePatch`) instead of 0.4's `IJsonPatch` with an optional `value`. Narrow a decoded patch before reading `value` or `oldValue` (`if (p.op !== "remove") p.value`); a variable typed the 0.4 way (`{ op: Op; path: string; value?: any }`) no longer assigns to `encodePatch`'s parameter: type it as `JsonPatch`.
- `PatchPack.decodeState` returned `any` (its `T` was ignored); it now returns `T`, which defaults to `unknown`: pass your state type (`decodeState<State>(bytes)`) where the result was used without one. `PatchPack.decode` returns `unknown` instead of `any`.
- `encodePatch(patch, updateSchema)`: `updateSchema` is ignored; the schema always follows the patches.
- The exports `Schema`, `check`, `ARRAY_NODE`, `MAP_NODE`, `OP_ADD`, `OP_REPLACE`, `OP_REMOVE` and the types `IJsonPatch`, `IReversibleJsonPatch`, `ISchemaNode`, `ISchemaType`, `NodeType`, `TSchemaType`, `TSchemaPatch`, `Type` are removed. Use `JsonPatch` (a union of `AddPatch`, `ReplacePatch`, `RemovePatch`) for patches; decoded patches are assignable to fast-json-patch's `Operation[]`, but an `Operation[]` (which allows `move`, `copy` and `test`) is not accepted by `encode`.
- Patch paths follow RFC 6901 and 6902 strictly: a path must start with `/`; `replace` and `remove` need an existing target (an array index below the length, a map key or typed prop whose value is not `undefined`). Use `add` to set a prop or map key that is absent.
- A map value that is `undefined` (or a function or symbol) is absent, as in JSON (it was a key the client did not have): `replace` and `remove` of it throw `BAD_PATH`.
- An object with a `toJSON` method is encoded as what `toJSON()` returns, also when it is an instance of a declared class (as `JSON.stringify` does), when the method is an enumerable own property or inherited from a prototype other than `Object.prototype` (on instances of a declared class whose constructor creates a `toJSON` property, also a non-enumerable one); a `toJSON` on `Object.prototype` (of any realm) is not called, and a `toJSON` that is not a function (an own `toJSON: null` over an inherited method, or a getter that gives no function) leaves the object encoded by its keys. Whether a class's prototype has a `toJSON` method is decided once per encoder, at its first instance; a `toJSON` getter on a prototype is read on each instance.
- An object's keys are what `for…in` lists: enumerable inherited properties are encoded too (0.4.2 and `JSON.stringify` take own keys only). `Date` and binary values are still encoded as such; they are recognized by what they are (also from another realm), and an object that only inherits from `Date.prototype` or a typed array prototype throws `UNSUPPORTED`.
- A map key with a lone surrogate (half of a surrogate pair) throws; in string values lone surrogates become U+FFFD.
- The package has an `exports` map: `import` resolves to `dist/index.mjs`, `require` to `dist/index.js`; files inside `dist/` can no longer be imported directly. The `browser` field is removed (bundlers use the ESM build).
- The script-tag bundle `browser/patchpack.min.js` (and `browser/patchpack.js`) is a plain script that sets the global `patchpack`; it was a UMD bundle, so loading it with `require` or an AMD loader no longer works (use the package entry instead).
- `new PatchPack(types)`: a class in `types` must be constructible without arguments (`INVALID_OPTION` instead of the constructor's own error), and `types` must be an object (`null` throws `INVALID_OPTION`). A class whose `name` is not a string (a static `name` property) throws `INVALID_OPTION` at the first call that encodes or decodes.
- Objects and arrays nest at most 500 levels deep, on both sides: 0.4.2 encoded deeper nesting, which now throws `LIMIT`.
- Node.js 22 or newer is required.

### New

- `PatchEncoder(options?)`: `reset(state, { types? })`, `snapshot(state, { types? })`, `encode(patch | patch[])`, `encodeValue(value)`, `stats`.
- `PatchDecoder(options?)`: `decodeState(snapshot)`, `decode(message)`, `decodeValue(bytes)`, `stats`.
- `encodeValue(value, options?)` / `decodeValue(bytes, options?)`: a single value without a session. Values are self-contained, also those of `PatchEncoder.encodeValue`: map keys are written in full and only the declared `types` and `strings` apply (a decoder uses its own declarations), so a value decodes the same on any decoder with those declarations, at any point of a session or without one. An options object of `encodeValue` / `decodeValue` is read once, at its first use: later changes to it are not seen (pass a new options object).
- `PatchPack` instance methods `encode(value)` and `decode(buffer)`: a single value with the instance's types (the static `PatchPack.encode` / `PatchPack.decode` have none).
- The decoding functions (`decodeState`, `decode`, `decodeValue`, and `PatchPack.decodeState` / `decodePatch` / `decode`) take a `Uint8Array` or `Buffer`, an `ArrayBuffer` (a WebSocket with `binaryType = "arraybuffer"`), a `SharedArrayBuffer` or a `DataView`, an `Int8Array` or `Uint8ClampedArray`, also from another realm (type `BinaryInput`); anything else, a detached buffer and a view out of the bounds of a resizable buffer that shrank throw `MALFORMED` instead of decoding garbage or an empty patch list. A `Buffer` is read through a plain `Uint8Array` view of its bytes, without copying; decoded binary values are copies with a buffer of their own and a decoder keeps no reference to its input, so the input's memory can be reused right after the call.
- Options (`EncoderOptions`, `DecoderOptions`, `ValueOptions`): `types`, `strings` (declared string values sent as an index), `maxKeys` (session key table size), `maxArrayLength`, `codegen` (`true`, `false` or `"auto"` for environments that block `new Function`) and `sessionCheck` (patch messages carry the session epoch, so a client that missed a `reset`, or that still has the session of another encoder such as a restarted server, throws instead of decoding against the wrong schema). Options are checked: an invalid value or an unknown name (a misspelling) throws `INVALID_OPTION`; only own enumerable properties are read, also of the `types` object (an inherited key is not a type), and each once: `strings` and the prop arrays of `types` are copied before they are checked (a sparse array throws `INVALID_OPTION`).
- Values: `undefined`, `Date` (also invalid dates), binary (typed arrays, `DataView`, `ArrayBuffer`, `SharedArrayBuffer`, decoded as `Uint8Array`), objects with `toJSON`, and the `oldValue` of `replace` and `remove`.
- `snapshot(state, { types: false })` leaves the declared types and strings out and sends a 4-byte fingerprint instead: a decoder created with other declarations throws instead of decoding wrong props.
- `PatchpackError` with `code`: `MALFORMED`, `OUT_OF_SYNC`, `BAD_PATH`, `POISONED`, `LIMIT`, `INVALID_OPTION`, `UNSUPPORTED`, `REENTRANT`. A decoder that missed a message throws `OUT_OF_SYNC` when a patch's target does not exist; `MALFORMED` errors say what was decoded and at which byte. Errors are `PatchpackError`s also with a frozen `Error.prototype` (`node --frozen-intrinsics`, SES `lockdown()`).
- `REENTRANT`: an encoder's `reset`, `snapshot` or `encode` called from code that runs during encoding (a `toJSON`, a getter, a Proxy trap) while one of them or `encodeValue` runs on it, and a decoder's `decodeState`, `decode` or `decodeValue` called from a setter on `Object.prototype` (which a decoded map key's assignment calls) while one of them runs on it, throw instead of corrupting the call in progress. The value functions `decodeValue(bytes, options?)` and `PatchPack`'s `decode` called that way decode with a decoder of their own.
- Hostile or corrupted input is rejected with `MALFORMED` or `LIMIT` in time and memory bounded by the message size (a string longer than the JavaScript engine allows is `LIMIT` too); invalid UTF-8 decodes exactly as `TextDecoder` decodes it. The code generated for the type tables that snapshots bring is the only thing a process keeps after a decoder is gone, and it is capped: 256 functions for all snapshots together, none for a type whose props are longer than 2 048 characters as JSON, at most about 22 MB. A snapshot whose strings and map keys together are longer than the engine's longest string, or a message larger than the engine can allocate, throws `LIMIT` when it is encoded, and a binary value larger than that when it is decoded.
- An encoder that fails half-way through a change refuses further patches and snapshots until `reset`, and a decoder further patches until the next snapshot, so neither drifts silently (values do not depend on the session and still work); a snapshot that fails before its body leaves the decoder's session intact, and one that fails later leaves nothing behind for the next snapshot.

### Fixes

- A patch inside an object that an earlier patch replaced is encoded correctly (0.4.2 threw "Cannot add new node - wrong path").
- Decoded objects get their keys as own properties, as `JSON.parse` makes them: a key named `__proto__` does not change the prototype, and keys such as `toString` or `constructor` are decoded with a frozen `Object.prototype` (`node --frozen-intrinsics`, SES `lockdown()`), also in a bundle that is not strict mode, and with `get` or `set` added to `Object.prototype`; typed props are own properties whatever `Object.prototype` has.

### Performance

Measured with the benchmark in the repository (`bench/`, Node 26, a fresh process per cell, median of 3 runs) on typed chat states, against 0.4.2 from npm; times per snapshot or per patch:

| case | 0.4.2 | 0.5.0 |
|---|---:|---:|
| snapshot encode, 50 users / 1 000 messages | 825 µs | 77.0 µs |
| snapshot decode, 50 users / 1 000 messages | 274 µs | 55.8 µs |
| snapshot encode, 100 users / 10 000 messages | 48.2 ms | 718 µs |
| snapshot decode, 100 users / 10 000 messages | 2.85 ms | 531 µs (rounds 520–690; bimodal, see the [benchmark notes](https://github.com/udamir/patchpack/blob/master/bench/RESULTS.md)) |
| primitive patch encode | 2.05 µs | 141 ns |
| primitive patch decode | 258 ns | 62 ns |
| message push encode, state of 10 000 users and messages | 204 µs | 583 ns |
| message push decode, state of 10 000 users and messages | 74.9 µs | 532 ns |
| snapshot size, 50 users / 1 000 messages | 73 484 bytes | 67 712 bytes |
| average primitive patch size | 17.7 bytes | 15.4 bytes |

### Requirements

Node.js 22 or newer, or a browser or bundler target with ES2020 (the npm entries and the script bundle `browser/patchpack.min.js`, global `patchpack`, are ES2020). TypeScript 5.7 or newer for the type declarations. No runtime dependencies.
