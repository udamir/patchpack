# PatchPack clients

The [TypeScript package](../README.md) defines the reference bytes. The [C# SDK](dotnet/README.md) is a managed implementation for .NET and Unity. [C++20](cpp/patchpack.hpp) implements the native codec. [Java](java/PatchPack.java), [Dart](dart/patchpack.dart) and [Swift](swift/PatchPack.swift) use that implementation through JNI, Dart FFI and the Swift C importer.

## Build and verify on macOS

Use Node 26, pnpm, .NET 10 SDK, Apple command line tools, JDK 21 and Dart 3. Set `JAVA_HOME` to the JDK root. Run these commands from the repository root.

```sh
pnpm install
pnpm build
node conformance/generate.mjs --check
dotnet run --project clients/dotnet/Tests -c Release
bash clients/bench/build.sh
DOTNET_TieredCompilation=0 node clients/bench/direct.mjs
```

The build script downloads the SHA-256-pinned [nlohmann/json 3.12.0 header](https://github.com/nlohmann/json/releases/tag/v3.12.0) into the build directory and runs the C++ fixture tests. Set `PP_BUILD` to an absolute path to reuse an existing build directory. The native library must be available to each binding at runtime. The script builds a desktop macOS library. Android, iOS and engine distribution packages and device measurements are still pending.

## Direct object locations

Use a location per live container. In C++, Java, Swift and Dart call `location(pointer)` after `reset` or `bind`. The empty pointer selects the root. Resolve new children after the batch that created them has finished. The JSON adapters have no application object identity, so callers cache these locations explicitly. C# also offers automatic registration using the original object references.

```cpp
Codec sender(Json::parse(R"({"types":{"Unit":["x","hp"]}})"));
Codec client;
client.bind(sender.reset(Json::parse(R"({"hero":{"x":2,"hp":100}})")));
auto hero = sender.location("/hero");
auto batch = sender.beginBatch();
batch.replaceAt(hero, 0, 7.5); // x is field 0
batch.replaceAt(hero, 1, 80);  // hp is field 1
auto bytes = batch.finish();
client.apply(bytes);
```

```cs
var unit = new Dictionary<string, object?> { ["x"] = 2, ["hp"] = 100 };
var sender = new PatchEncoder(new[] { new TypeDefinition("Unit", "x", "hp") });
var locations = new Dictionary<object, PatchEncoder.Location>();
var snapshot = sender.BindState(unit, (source, loc) => locations[source] = loc);
var batch = sender.BeginBatch();
batch.ReplaceAt(locations[unit], 0, 7.5);
batch.EditAt(locations[unit], Patch.Replace("hp", 80, 100));
var bytes = batch.Finish();
```

| Operation | C++, Java, Dart and Swift | C# |
| --- | --- | --- |
| Resolve parent | `location("/hero")` | `Locate("/hero")` or `BindState` callback |
| Queue numeric replacement | `replaceAt(hero, 0, 7.5)` | `ReplaceAt(hero, 0, 7.5)` |
| Queue a structural edit | `editAt(parent, operation)` | `EditAt(parent, Patch.Add("pet", pet))` |
| Queue a regular pointer patch | `patch(operation)` | `Patch(operation)` |
| Emit and clear | `finish()` | `Finish()` |

- Numeric replacements require an existing number and a declared field index or array index. Map slots can move during compaction, so use a raw key for maps. Native direct edits accept an ordered JSON object in C++ or JSON text in the bindings, for example `{"op":"add","key":"a/b","value":[8]}`. The key is literal. Array keys are numbers. C# uses the raw field name or decimal array index in the direct edit's path argument. Regular patches still require full escaped pointers.
- Batches preserve order, clear on finish and can be reused. Cache locations only for the stream that created them. Array shifts preserve child identity. Replacing or removing a subtree invalidates its locations even if another node reuses an ID. A new snapshot installation invalidates previous locations. Drop cached entries for retired objects. After a failed write, recover with a fresh snapshot before continuing.
- C# registers containers in parent-first order during snapshot and subtree encoding. Avoid reentering the encoder in the callback. Discard provisional registrations if encoding fails. Use `Locate` when the same object occurs at multiple paths.
- For read-only extraction of numeric replacements, use `decodeNumbers(frame, emit)` in C++, `DecodeNumbers(frame, span)` in C#, or `decodeNumbers(frame)` in the bindings. Results contain parent ID, slot and value. The decoder needs a matching installed snapshot. Discard partial output on error and avoid mutating the codec from the C++ callback. For structural operations, old values, or a live replica, use normal ordered replay. Numeric extraction leaves the replica unchanged.

See the [codec-only benchmark](bench/direct.md) for wire parity, latency and measurement scope.

## Use the native codec

```cpp
#include "patchpack.hpp"
using namespace patchpack;

Codec publisher(Json::parse(R"({"types":{"Unit":["x","hp"]}})"));
Codec replica;
replica.bind(publisher.reset(Json::parse(R"({"x":2,"hp":100})")));
auto x = publisher.prepare("/x");
auto frame = publisher.prepared(std::array<int32_t, 2>{x, 7});
replica.apply(frame);
auto state = replica.state(); // {"x":7,"hp":100}
```

```java
try (var sender = new PatchPack(); var client = new PatchPack()) {
    client.bind(sender.reset("{\"hp\":100}"));
    client.apply(sender.encode("[{\"op\":\"replace\",\"path\":\"/hp\",\"value\":80}]"));
    System.out.println(client.state());
}
```

```dart
final client = PatchPack(DynamicLibrary.open(libraryPath));
try {
  client.bind(snapshot);
  for (final frame in frames) { client.apply(frame); }
  print(client.state());
} finally {
  client.close();
}
```

```swift
let client = try PatchPack()
try client.bind(snapshot)
for frame in frames { try client.apply(frame) }
print(try client.state())
```

- Use one instance per ordered stream on one thread. In C++ pass ordered JSON values. The bindings accept and return UTF-8 JSON text for dynamic values. Pass options with `types` and `strings` in declaration order. Preserve map iteration order when comparing bytes. The [fixture conventions](../conformance/README.md) reserve `$wire` for binary, dates, undefined and non-finite numbers.
- `reset` creates a session and a snapshot. `snapshot` checkpoints a live session for another reader. `encode` takes an array of JSON Patch operations. `bind` installs a snapshot and `apply` processes a complete frame. Request a fresh snapshot after a failed frame. `state` exports the full document and is outside the replay timings. Use `encodeValue` and `decodeValue` for standalone messages.
- In the bindings, `prepare` takes a JSON array of pointer strings and returns a JSON array of local handle IDs. For typed numeric fields, pass alternating handle IDs and signed 32-bit values to `prepared` as Java `int[]`, Dart `Int32List` or Swift `[Int32]`. Keep handles with their original session and prepare them again after reset, bind or subtree replacement. The hot path bypasses JSON conversion. Encoded byte arrays are owned by the caller.
- The bindings expose direct replay and full state export. They do not expose per-change callbacks or detached patches. The native encoder accepts existing epoch sessions on bind. Fresh native sessions start without epoch checking. Use valid Unicode input. Invalid UTF-8 handling and extreme implementation limits have not been verified against all reference behavior.

See [the benchmark report](bench/README.md) for timings, allocation scope and the tested platforms.
