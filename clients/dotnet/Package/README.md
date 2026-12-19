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

## Indexed updates

Use `PatchEncoder.Locate` to resolve a container once, or register objects in the callback to `PatchEncoder.BindState`. Store locations per stream and discard them on reset or subtree removal. For typed objects, numeric slots follow the declared field order.

```csharp
var writer = new PatchEncoder(new[] { new TypeDefinition("Unit", "x", "y") });
var initial = writer.Reset(new Dictionary<string, object?> { ["x"] = 1, ["y"] = 2 });
var unit = writer.Locate();
var batch = writer.BeginBatch();
batch.ReplaceAt(unit, 0, 7.5);
batch.ReplaceAt(unit, 1, 4);
var frame = batch.Finish();
```

Send the snapshot before the first frame. Use `PatchDecoder.DecodeNumbers` to read numeric replacements into a caller-owned span without changing the replica. Use `ApplyBound` for full replay.

[Documentation](https://udamir.github.io/patchpack/) · [Source and Unity demo](https://github.com/udamir/patchpack/tree/master/clients/dotnet)
