# PatchPack
<img alt="npm" src="https://img.shields.io/npm/v/patchpack"> <img alt="npm type definitions" src="https://img.shields.io/npm/types/patchpack"> <img alt="GitHub" src="https://img.shields.io/npm/l/patchpack">

A binary serializer for a state object and the JSON Patches (RFC 6902) that change it. The server encodes the state once per client and then each patch as a few bytes; the client decodes them back into the state and the same JSON patches. It fits observable state and WebSockets well.

- The server and the client keep a mirrored schema of the state, so a patch names its target by a small node id instead of a path, and objects of declared types are written without keys.
- Map keys repeated within a session are sent once.
- No runtime dependencies; works in Node.js 22+ and browsers (ESM and CommonJS). The code needs ES2020; the types need TypeScript 5.7 or newer.

Originally it was part of [mosx](https://github.com/udamir/mosx) framework, but then it moved to separate package.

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
