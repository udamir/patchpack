# PatchPack

<img alt="npm" src="https://img.shields.io/npm/v/patchpack"> <a href="https://www.npmjs.com/package/patchpack"><img alt="Monthly npm downloads" src="https://img.shields.io/npm/dm/patchpack"></a> <img alt="npm type definitions" src="https://img.shields.io/npm/types/patchpack"> <img alt="GitHub" src="https://img.shields.io/npm/l/patchpack">

[Documentation](https://udamir.github.io/patchpack/) · [Demo](https://udamir.github.io/patchpack/game-stream) · [API](https://udamir.github.io/patchpack/api) · [Clients](https://udamir.github.io/patchpack/clients) · [Benchmarks](https://udamir.github.io/patchpack/benchmarks)

PatchPack is a binary codec for real-time state synchronization. Send an initial snapshot, then stream compact JSON Patch updates over WebSockets or any ordered transport. Clients can apply incoming updates directly to a state replica or decode them into JSON Patch operations.

Use PatchPack on its own or with [Mosx](https://github.com/udamir/mosx). The codec handles serialization and replay. Your application chooses what each client can see and delivers the messages in order.

## Features

- **Compact patch streams.** PatchPack uses compact node and slot IDs and reuses map keys within a session. Batch multiple operations into one ordered message.
- **Flexible state shapes.** Use ordinary objects and arrays. Optional type declarations omit field names from encoded objects and enable prepared handles for frequently updated scalar fields.
- **Direct updates.** Look up a container once with `encoder.location(path)` and mix indexed field updates with ordinary patches in one ordered batch.
- **Snapshots for late joins.** Give a new client the current state and continue streaming updates from the same session.
- **Two ways to replay updates.** Apply messages in place to a bound replica or decode them into JSON Patch operations.
- **No runtime dependencies.** Includes ES modules, CommonJS, TypeScript declarations and a standalone browser script.

## Install

```sh
npm install patchpack
```

## Quick start

A player starts with 100 health and takes 15 damage. The server sends two binary messages in order. The first contains the whole player. The second contains only the change.

### Server — encode

```js
import { PatchEncoder } from "patchpack"

const encoder = new PatchEncoder()
const player = { health: 100 }

const snapshot = encoder.reset(player)

player.health -= 15
const update = encoder.encode({
  op: "replace",
  path: "/health",
  value: player.health,
})
```

Send `snapshot` first, then `update`. Both are `Uint8Array` values.

### Client — decode and apply

```js
import { PatchDecoder } from "patchpack"

const decoder = new PatchDecoder()

// When the snapshot arrives
const player = decoder.bindState(snapshot)
console.log(player.health) // 100

// When the update arrives
decoder.applyBound(update)
console.log(player.health) // 85
```

Keep the same decoder for the stream. Each call to `applyBound()` updates the player in place.

## Batch movement with one location

The player has a position and combat stats. Resolve `/player/position` once to send both coordinates in one update. The player's name and stats stay unchanged.

### Server — encode a move

```js
import { PatchEncoder } from "patchpack"

const state = {
  player: {
    name: "Alice",
    position: { x: 0, y: 0 },
    stats: { health: 100, mana: 50 },
  },
}

const encoder = new PatchEncoder()
const snapshot = encoder.reset(state)
const location = encoder.location("/player/position")

const position = state.player.position
position.x = 12
position.y = 7

const batch = encoder.beginBatch()
batch.replaceAt(location, "x", position.x)
batch.replaceAt(location, "y", position.y)
const update = batch.finish()
```

Reuse the location and batch for the next move. Each `finish()` returns one message and clears the batch. Look up the location again if you replace the position, replace the player or reset the session.

### Client — decode and apply the move

```js
import { PatchDecoder } from "patchpack"

const decoder = new PatchDecoder()
const state = decoder.bindState(snapshot)
const position = state.player.position
console.log(position.x, position.y) // 0 0

decoder.applyBound(update)
console.log(position.x, position.y) // 12 7
console.log(state.player.stats.health) // 100
```

See [direct object locations](https://udamir.github.io/patchpack/api#direct-object-locations) for multiple players, indexed fields and object removal.

## Clients

| Language | Implementation | Distribution |
| --- | --- | --- |
| JavaScript / TypeScript | Reference codec for Node.js and browsers | npm and standalone browser bundle |
| C# | Managed .NET codec | NuGet and Unity alpha packages built from source |
| C++ | Native codec | Header and ordered JSON dependency |
| Java, Dart, Swift | C++ core through JNI, Dart FFI and the Swift C importer | Source bindings tested on macOS arm64 |

All six implementations produced identical packets for the 120-frame movement trace. Mobile and Unity IL2CPP validation is pending.

## Encoding and decoding benchmarks

In a world of 4,096 units, each frame updates 48 positions and one tick counter. **Direct batches cut median encoding time by 81% for ordered updates and 79% for shuffled updates** compared with JSON Pointer patches. All three PatchPack APIs produced identical bytes.

| JavaScript API | Encode µs | Decode µs | Bytes per frame |
| --- | ---: | ---: | ---: |
| PatchPack JSON Pointer patches | 9.857 / 10.627 | 1.173 / 1.380 | 337 / 385 |
| PatchPack direct batches | 1.852 / 2.229 | 1.175 / 1.412 | 337 / 385 |
| PatchPack prepared byte pairs | 0.203 / 0.218 | 0.194 / 0.226 | 337 / 385 |
| Colyseus Schema | 1.569 / 1.769 | — | 404 / 429 |

Each cell shows **ordered / shuffled** results across six runs. Times are medians per frame. Patch application is excluded, so Colyseus has no separate decode time here.

Direct batches include queueing the writes. Colyseus starts with changes already tracked. Prepared byte pairs reuse buffers and require two unsigned bytes per object. They decode into packed values instead of JSON Patch objects.

## Game stream benchmark

One game-stream run with 4,096 starting objects and 120 updates at 20 per second. Total traffic includes the initial snapshot. The p95 delay is modeled at 256 kb/s with 40 ms of one-way latency.

| Codec | Avg. per update | Total traffic | p95 change-to-apply |
| --- | ---: | ---: | ---: |
| PatchPack | 541 B | 120.3 KiB | 57.8 ms |
| Colyseus Schema | 569 B | 158.6 KiB | 58.8 ms |
| JSON (UTF-8) | 6.5 KiB | 953.0 KiB | 18.0 s |
| MessagePack | 5.1 KiB | 716.7 KiB | 13.1 s |
| CBOR | 5.2 KiB | 727.7 KiB | 13.3 s |

PatchPack used 24% less total traffic than Colyseus Schema in this run. The modeled p95 delay differed by 1 ms. [Full benchmark suite](https://github.com/udamir/patchpack/blob/master/bench/RESULTS.md)

## License

MIT
