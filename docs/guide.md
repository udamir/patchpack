# Getting started

```sh
npm install patchpack
```

Start an encoder session with a snapshot. Send that snapshot to the receiver before sending incremental patches. Use one decoder per ordered stream.

```ts
import { PatchDecoder, PatchEncoder } from "patchpack"

const encoder = new PatchEncoder()
const decoder = new PatchDecoder()
const snapshot = encoder.reset({ player: { health: 100 } })
const replica = decoder.bindState<{ player: { health: number } }>(snapshot)

const packet = encoder.encode({ op: "replace", path: "/player/health", value: 85 })
decoder.applyBound(packet)
console.log(replica.player.health) // 85
```

Use `decodeState()` and `decode()` on a separate decoder when you need the patch objects. `applyDecodedPatches()` can apply them to the decoded document. For independent messages, use `encodeValue()` and `decodeValue()`.

Try the [YAML playground](./playground.md) to inspect snapshots and patch payloads. See the [API reference](./api.md) for configuration and recovery, and the [wire format](./spec.md) for byte layouts.

## Browser script

A script-tag build exposes the global `patchpack`:
```html
<script src="https://cdn.jsdelivr.net/npm/patchpack@1.0.0/browser/patchpack.min.js"></script>
```

## Typed session example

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
