# Choose a PatchPack client

A TypeScript server can send the same snapshot and ordered updates to clients written in six languages. Each client owns a decoder for that stream. Client libraries can also encode updates for streams they publish.

| Language | Implementation | Available today |
| --- | --- | --- |
| JavaScript / TypeScript | Reference implementation | [npm and browser builds](./guide.md). Indexed batches are available from 1.1 onward. |
| C# | Managed .NET Standard 2.1 library | [NuGet and Unity 6 alpha builds](./dotnet.md) from source, plus a live demo |
| C++20 | Header with nlohmann ordered JSON | Native source and conformance tests |
| Java | JNI binding to C++ | Java 21 desktop sample |
| Dart | FFI binding to C++ | Dart AOT desktop sample |
| Swift | C importer for the native bridge | Swift desktop sample |

The [desktop benchmark](./benchmarks.md) checks all six encoders against the same TypeScript packets. Native measurements cover macOS arm64. Android, iOS, Unity IL2CPP, Unreal and Godot builds still need [platform validation](./client-roadmap.md).

## Replay a TypeScript stream

The [getting started example](./guide.md) sends a snapshot containing a player with 100 health, then a packet that changes health to 85. The examples below assume the transport has already delivered those two binary messages as `snapshot` and `packet`. For a continuous stream, repeat the apply call once per complete packet.

::: code-group

```ts [TypeScript]
import { PatchDecoder } from "patchpack"

const client = new PatchDecoder()
const state = client.bindState<{ player: { health: number } }>(snapshot)
client.applyBound(packet)
console.log(state.player.health) // 85
```

```csharp [C#]
var client = new PatchPack.PatchDecoder();
client.BindState(snapshot);
client.ApplyBound(packet);
var state = client.Replica;
```

```cpp [C++]
patchpack::Codec client;
client.bind(snapshot);
client.apply(packet);
auto state = client.state();
```

```java [Java]
try (var client = new patchpack.PatchPack()) {
    client.bind(snapshot);
    client.apply(packet);
    System.out.println(client.state());
}
```

```dart [Dart]
final client = PatchPack(DynamicLibrary.open(libraryPath));
try {
  client.bind(snapshot);
  client.apply(packet);
  print(client.state());
} finally {
  client.close();
}
```

```swift [Swift]
let client = try PatchPack()
try client.bind(snapshot)
try client.apply(packet)
print(try client.state())
```

:::

Java, Dart and Swift need the native library at runtime. Their `state()` method serializes the whole document as JSON text. Use it for inspection and account for that cost separately from decoding. The C# and TypeScript examples expose live replicas.

## Publish frequent changes

Use an object location to skip repeated path lookups. TypeScript and C# can register containers in a callback while encoding the snapshot. In TypeScript and the native clients, resolve the parent once with `location("/player")` after installing the snapshot. Resolve new children after the batch that created them finishes.

| Task | TypeScript | C# | C++, Java, Dart and Swift |
| --- | --- | --- | --- |
| Resolve a container | `location(path)` | `Locate(path)` | `location(path)` |
| Start a reusable queue | `beginBatch()` | `BeginBatch()` | `beginBatch()` |
| Write a numeric slot | `replaceAt` | `ReplaceAt` | `replaceAt` |
| Edit a container | `addAt`, `replaceAt`, `removeAt` | `EditAt` | `editAt` |
| Queue a JSON Pointer operation | `patch` | `Patch` | `patch` |
| Encode and clear | `finish()` | `Finish()` | `finish()` |

Use field indexes for declared objects, positions for arrays and raw names for map keys. A removed container's location expires even if the same ID is reused. Keep locations local to the encoder and stream that created them.

For a concrete example, see [direct object locations](./api.md#direct-object-locations) and the [native client build instructions](https://github.com/udamir/patchpack/tree/master/clients).
