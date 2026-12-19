# PatchPack for .NET and Unity

The managed codec targets .NET Standard 2.1. The source in `Package/Runtime` builds into the .NET library and is also imported directly by the Unity package. The codec has no runtime package dependencies.

```csharp
using System.Collections.Generic;
using PatchPack;

var encoder = new PatchEncoder();
var decoder = new PatchDecoder();
var snapshot = encoder.Reset(new Dictionary<string, object?> { ["hp"] = 100 });
var replica = (IReadOnlyDictionary<string, object?>)decoder.BindState(snapshot)!;

decoder.ApplyBound(encoder.Encode(Patch.Replace("/hp", 85)));
System.Console.WriteLine(replica["hp"]); // 85
```

- Send a snapshot, then one complete patch frame at a time in order. `Snapshot()` writes the encoder's current state for a later join. `BindState()` installs a fresh decoder session.
- Use `ApplyBound` when you only need the live replica. `Decode` also returns detached JSON Patch operations. With an optional listener, `ApplyBound` reports changes in frame order after replay succeeds. Treat the replica and its contents as read-only.
- Values are dictionaries with string keys, lists of object values, strings, bools, numeric primitives, null, `Undefined.Value`, `byte[]`, and `WireDate` or `DateTimeOffset`. Decoded numbers are boxed doubles. Use strings for exact application integers outside JavaScript's safe integer range. The encoder writes maps in the input's enumeration order and typed fields in declaration order.
- Use `TypeDefinition` for stable shapes and declared strings for repeated values. Use `PrepareField` and `EncodePrepared` for repeated scalar writes to live typed objects. A prepared handle becomes stale when its node is removed or the encoder is reset. Batch prepared replacements into one frame to amortize wire and allocation costs.
- `EncodeValue` and `DecodeValue` handle detached payloads. Encoder outputs own their bytes. Decode calls consume a span without retaining the receive buffer. After a partial replay failure, request a snapshot and replace the old replica.

## Run the Unity demo

From the repository root, build the TypeScript package and launch the loopback server on Node.js 22.18+.

```sh
pnpm install
pnpm build
node clients/dotnet/Server/server.mts
```

Open [UnityDemo](UnityDemo) in Unity 6.0 LTS. Select **PatchPack → Open Stream Demo** and press **Play**. Two cubes move in response to server patches. A third appears and despawns. The HUD shows the applied update count. The local Unity package is resolved from the neighboring `Package` directory. The server sends a snapshot on every new connection, followed by ordered binary patches at 20 Hz. A four-byte little-endian length prefixes each HTTP stream frame.

## Verify and benchmark

Run from the repository root with .NET 10 SDK. The fixture tests compare C# encoding byte for byte with the TypeScript reference and check state after each frame. The HTTP smoke test uses the same stream reader as Unity.

```sh
dotnet run --project clients/dotnet/Tests -c Release
node clients/dotnet/Server/smoke.mjs
dotnet run --project clients/dotnet/Tests -c Release -- --bench
```

The benchmark uses a typed 4,096-unit world and moves 48 units per update. It reports p50/p95 and managed allocations for snapshots, per-update encoding, direct replay, and replay with JSON Patch materialization. Transport, rendering, and fixture setup are outside those timings. Unity and IL2CPP performance require measurement in a player build.

Direct replay updates typed slots without building JSON Pointer paths or patch objects. Small integers use shared immutable boxes. New entities, strings, larger or fractional numbers, and listener notifications can allocate.

### JavaScript and C# comparison

Run from the root with Node 26 and .NET 10.

```sh
pnpm build
dotnet build clients/dotnet/Tests -c Release
node clients/dotnet/Tests/compare.mjs
```

The runner alternates launch order across six pairs of fresh processes. It checks identical snapshot and update bytes, verifies prepared encoding against ordinary encoding, and checks tick and moving unit positions after every update. Both sides reuse 120 batches of small integers. Each process warms up before timing 140 snapshots per direction, 24,000 updates per operation and 12,000 decodes to patches. Field preparation is outside the timings.

Median of six runs in microseconds per operation on macOS arm64 with Node 26.13.1 and .NET 10.0.16. Both produced a 43,988-byte snapshot and averaged 336.8 bytes per update.

| Operation | JS p50 | JS p95 | C# p50 | C# p95 |
| --- | ---: | ---: | ---: | ---: |
| Snapshot encode | 683.67 | 799.27 | 702.36 | 7,447.69 |
| Snapshot bind | 409.44 | 539.50 | 694.93 | 5,195.27 |
| Ordinary update encode | 9.71 | 10.56 | 8.86 | 17.84 |
| Prepared update encode | 1.65 | 1.96 | 1.44 | 1.58 |
| Direct update replay | 1.54 | 1.71 | 1.12 | 1.25 |
| Decode to patches | 2.04 | 2.29 | 8.77 | 9.84 |

For a game client, compare direct replay. Across runs its p50 rounded to 1.54 µs in JS and ranged from 1.12 to 1.17 µs in C#. The last row measures different work. C# also updates the replica while producing detached patches. JS returns operations and leaves application to the caller.

The [six-client report](../bench/README.md) covers a separate rotating run, profiling, allocations and limitations. The prepared integer path reduced update latency. Snapshot encode p95 increased from 5.10 ms to 7.45 ms across the two comparison runs.
