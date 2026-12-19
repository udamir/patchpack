# C# client and Unity demo

The C# codec provides snapshot encoding, ordered patch encoding, and direct client replay for .NET Standard 2.1 and Unity 6. The TypeScript and C# implementations use the same [wire format](./spec.md).

## Install the alpha

The .NET and Unity packages share the same managed source. Build them from the repository root with the .NET 10 SDK and npm.

```sh
dotnet pack clients/dotnet/PatchPack.csproj -c Release -o artifacts
npm pack ./clients/dotnet/Package --pack-destination artifacts
```

For a .NET project, add the local package with `dotnet add package PatchPack --version 0.1.0-alpha.1 --source /absolute/path/to/artifacts`. In Unity 6, select **Install package from tarball** in Package Manager and choose `com.patchpack.codec-0.1.0-alpha.1.tgz`. The demo project already references the local package. Unity Editor and IL2CPP validation are pending.

## Send and replay an indexed update

Use `PatchEncoder.Locate` to resolve a container once, or register objects in the callback to `PatchEncoder.BindState`. Store locations per stream and discard them on reset or subtree removal. For typed objects, numeric slots follow the declared field order.

```csharp
using PatchPack;
using System.Collections.Generic;

var writer = new PatchEncoder(new[] { new TypeDefinition("Unit", "x", "y") });
var initial = writer.Reset(new Dictionary<string, object?> { ["x"] = 1, ["y"] = 2 });
var unit = writer.Locate();
var batch = writer.BeginBatch();
batch.ReplaceAt(unit, 0, 7.5);
batch.ReplaceAt(unit, 1, 4);
var frame = batch.Finish();

var client = new PatchDecoder();
var replica = (IReadOnlyDictionary<string, object?>)client.BindState(initial)!;
client.ApplyBound(frame);
System.Console.WriteLine(replica["x"]); // 7.5
```

Use `DecodeNumbers(frame, destination)` to extract numeric replacements into a caller-owned span without modifying the replica. Use `ApplyBound` to advance a live replica. For the [codec timings](./benchmarks.md), only numeric extraction was timed on the receiving side.

## Run the Unity demo

The sample server sends a snapshot, then moves two units and periodically adds or removes a third. The Unity scene updates from the decoder's replica.

From a repository checkout, build the TypeScript package and launch the sample server.

```sh
pnpm install
pnpm build
node clients/dotnet/Server/server.mts
```

Open `clients/dotnet/UnityDemo` in Unity 6. Select **PatchPack → Open Stream Demo** and press **Play**. The C# SDK README is at `clients/dotnet/README.md`.

For frequently updated typed scalar fields, prepare handles once and send an ordered batch of prepared replacements. On the client, use `ApplyBound` to update the replica without allocating JSON Patch objects or paths. Use `Decode` when the caller also needs the operations.

Run the Release benchmark with `dotnet run --project clients/dotnet/Tests -c Release -- --bench`. It reports p50/p95 latency and managed allocations for snapshots, updates, and direct replay.

See the [client SDK roadmap](./client-roadmap.md) for additional platforms and planned validation.
