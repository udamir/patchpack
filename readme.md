# PatchPack

<img alt="npm" src="https://img.shields.io/npm/v/patchpack"> <a href="https://www.npmjs.com/package/patchpack"><img alt="Monthly npm downloads" src="https://img.shields.io/npm/dm/patchpack"></a> <img alt="npm type definitions" src="https://img.shields.io/npm/types/patchpack"> <img alt="GitHub" src="https://img.shields.io/npm/l/patchpack">

[Documentation](https://udamir.github.io/patchpack/)

PatchPack is a binary codec for real-time state synchronization. Send an initial snapshot, then stream compact JSON Patch updates over WebSockets or any ordered transport. Clients can apply incoming updates directly to a state replica or decode them into JSON Patch operations.

Originally it was part of [mosx](https://github.com/udamir/mosx) framework, but then it moved to separate package.

## Features

- **Compact patch streams.** PatchPack uses compact node and slot IDs and reuses map keys within a session. Batch multiple operations into one ordered message.
- **Flexible state shapes.** Use ordinary objects and arrays. Optional type declarations omit field names from encoded objects and enable prepared handles for frequently updated scalar fields.
- **Snapshots for late joins.** Give a new client the current state and continue streaming updates from the same session.
- **Two ways to replay updates.** Apply messages in place to a bound replica or decode them into JSON Patch operations.
- **No runtime dependencies.** Supports Node.js 22+ and ES2020 browsers, with ESM, CommonJS, and a standalone browser script. TypeScript declarations support 5.7+.

## Install

```sh
npm install patchpack
```

## Quick start

Send the snapshot first, then deliver patch messages in order.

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

## Benchmark snapshot

One game-stream run with 4,096 starting objects and 120 updates at 20 per second. Total traffic includes the initial snapshot. The p95 delay is modeled at 256 kb/s with 40 ms of one-way latency.

| Codec | Avg. per update | Total traffic | p95 change-to-apply |
| --- | ---: | ---: | ---: |
| PatchPack | 541 B | 120.3 KiB | 57.8 ms |
| Colyseus Schema | 569 B | 158.6 KiB | 58.8 ms |
| JSON (UTF-8) | 6.5 KiB | 953.0 KiB | 18.0 s |
| MessagePack | 5.1 KiB | 716.7 KiB | 13.1 s |
| CBOR | 5.2 KiB | 727.7 KiB | 13.3 s |

PatchPack used 24% less total traffic than Colyseus Schema, with similar update delay. [Game-stream results and methodology](docs/game-stream.md#example-run) · [Full benchmark suite](bench/RESULTS.md)

## Documentation

- [Guide and browser setup](docs/guide.md)
- [API reference](docs/api.md)
- [Wire format](docs/spec.md)
- [YAML playground](docs/playground.md) and [game stream demo](docs/game-stream.md)

Run `pnpm docs:dev` from the repository to open the docs portal and try the demos.

## License

MIT
