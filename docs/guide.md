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

## Choose an update method

| Workload | Start with |
| --- | --- |
| Occasional edits or dynamic keys | `encode(patch)` or `encode(patches)` using JSON Pointer paths |
| One hot scalar on a declared object | `prepareField()` and `encodePrepared()` |
| Movement mixed with spawns and removals | [Direct object locations](./api.md#direct-object-locations) and a reusable batch |
| Two unsigned bytes per object, such as tile coordinates | [Prepared byte pairs](./api.md#prepared-byte-pairs) and caller-owned buffers |

The location and byte-pair APIs are available in PatchPack 1.1 and later.

## Frequent updates in 1.1

Resolve the nested position once. The declared field order in `Position` lets you use slot 0 for `x` and slot 1 for `y`.

### Server — encode a move

```ts
import { PatchEncoder } from "patchpack"

const state = {
  player: {
    name: "Alice",
    position: { x: 0, y: 0 },
    stats: { health: 100, mana: 50 },
  },
}

const encoder = new PatchEncoder({ types: { Position: ["x", "y"] } })
const snapshot = encoder.reset(state)
const location = encoder.location("/player/position")

const position = state.player.position
position.x = 12
position.y = 7

const batch = encoder.beginBatch()
batch.replaceAt(location, 0, position.x)
batch.replaceAt(location, 1, position.y)
const update = batch.finish()
```

### Client — decode and apply the move

```ts
import { PatchDecoder } from "patchpack"

const decoder = new PatchDecoder()
type GameState = {
  player: {
    name: string
    position: { x: number, y: number }
    stats: { health: number, mana: number }
  }
}

const replica = decoder.bindState<GameState>(snapshot)
const position = replica.player.position
console.log(position.x, position.y) // 0 0

decoder.applyBound(update)
console.log(position.x, position.y) // 12 7
console.log(replica.player.stats.health) // 100
```

Reuse the batch after `finish()`. Replacing a container invalidates its location. Look up the replacement after encoding it. To register all objects automatically, use [the encoder callback](./api.md#direct-object-locations). Use separate sessions for different client views.

## Joining and reconnecting

1. Keep the authoritative state in your application. Encoding an operation updates the encoder’s tracking data. It does not update the source object for you.
2. For a late joiner, call `encoder.snapshot(currentState)` with the state matching all encoded updates. Install the result with a fresh decoder and deliver only subsequent frames.
3. For a missing or out-of-order frame, stop replay and request a current snapshot. If the sender has also lost its session, start again with `reset()` or `bindState()` and send the new snapshot to every affected receiver.

A single encoded packet can go to multiple clients that share the same snapshot history and permissions. For a private inventory or fog of war, build the visible state before encoding. Keep a separate encoder and location table for each distinct stream.

## Browser script

For a local build, load `browser/patchpack.min.js` from your application. The script exposes the global `patchpack`. To load the same bundle from a CDN, include this script in your page.
```html
<script src="https://cdn.jsdelivr.net/npm/patchpack@1.1.0/browser/patchpack.min.js"></script>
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
