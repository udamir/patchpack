# PatchPack client SDK roadmap

The [client guide](./clients.md) lists the available codecs and sample applications. The next steps are platform packaging, on-device verification and engine integration. The TypeScript implementation remains the reference for the [wire format](./spec.md).

## Language and platform priorities

JetBrains' 2025 game-development survey asked which languages respondents had used for game projects in the preceding year. It reported C# at 40%, C++ at 29%, Python at 19%, JavaScript at 17%, Java at 14%, and TypeScript at 10%. Respondents could report multiple languages and project work includes tools as well as shipped game code. The figures indicate project usage among survey respondents. Python is useful for tooling and fixtures. It has lower priority for this client SDK plan. [JetBrains game-development survey](https://lp.jetbrains.com/the-state-of-gamedev-2025/)

GDC's November 2026 survey gives a separate engine-level signal. It reports Unreal at 35%, Unity at 28%, and proprietary engines at 23%. Among respondents working at indie studios, 11% reported using Godot. These are survey responses about engine use, and Unreal teams can combine C++ and Blueprint. [GDC November 2026 industry report](https://gdconf.com/state-of-the-game-industry-november-2026/) · [Unreal C++ and Blueprint](https://dev.epicgames.com/documentation/unreal-engine/coding-in-unreal-engine-blueprint-vs-cplusplus)

| Priority | Language | Client targets |
| --- | --- | --- |
| Available | TypeScript / JavaScript | Browser games such as Phaser. Add portable binary-transport examples and retain the TypeScript implementation as the interoperability reference. [Phaser documentation](https://docs.phaser.io/phaser-editor/) |
| First native SDK | C# | Unity desktop, Android, and iOS. Use an engine-independent .NET SDK, then verify the Unity package and IL2CPP player builds. [Unity .NET profiles](https://docs.unity3d.com/6000.0/Documentation/Manual/dotnet-profile-support.html) · [Unity IL2CPP](https://docs.unity3d.com/6000.0/Documentation/Manual/scripting-backends-il2cpp.html) |
| Second native SDK | C++ | Unreal and custom engines. Keep the decoding library engine-independent and expose an optional Blueprint-facing Unreal plugin. [Unreal C++ and Blueprint](https://dev.epicgames.com/documentation/unreal-engine/coding-in-unreal-engine-blueprint-vs-cplusplus) |
| Next engine integration | GDScript and C# | Expose the C++ core to GDScript through a Godot 4 GDExtension. Offer the managed SDK to Godot .NET users on verified export targets. [Godot scripting languages](https://docs.godotengine.org/en/stable/getting_started/step_by_step/scripting_languages.html) |
| Native mobile SDKs | Kotlin / Java and Swift | One JVM library for Kotlin and Java clients, including Android and libGDX. One Swift package for native iOS clients such as SpriteKit and live companion apps. [Android Kotlin-first](https://developer.android.com/kotlin/first) · [libGDX](https://libgdx.com/) · [Apple Swift](https://developer.apple.com/swift/) |
| Demand-driven | Lua, Luau, GML, Rust | Validate real projects before maintaining additional ports. Consider Lua for Defold, a distinct Luau integration for Roblox, GML for GameMaker, and Rust for Bevy. [Defold](https://defold.com/manuals/writing-code/) · [Roblox HttpService](https://create.roblox.com/docs/reference/engine/classes/HttpService) · [Flutter Games Toolkit](https://docs.flutter.dev/resources/games-toolkit) · [GameMaker](https://manual.gamemaker.io/lts/en/GameMaker_Language.htm) · [Bevy](https://bevy.org/) |

## Mobile apps

| App type | Recommended path | Release check |
| --- | --- | --- |
| Unity or Unreal mobile game | Use the C# or C++ engine SDK. Prioritize a Unity Android and iOS sample in the first native release. | Run a production build on physical Android and iOS devices. Test background/foreground transitions, reconnects, and steady-state allocations. |
| Native Android app or game | Use a Java-callable JVM library with Kotlin-first samples and a prepared binary-message adapter. Establish the minimum Android API from a real consuming app. | Run the same fixtures on the JVM and Android ART. Ship a Maven artifact and verify a release build with minification enabled. [Android Kotlin-first](https://developer.android.com/kotlin/first) |
| Native iOS app or game | Start with a Swift Package Manager wrapper around the proven C++ core through a narrow C interface. Surface Swift values and errors, and make byte ownership explicit. | Test simulator and device builds, plus sample delivery to a SwiftUI or SpriteKit client. [Swift packages](https://developer.apple.com/documentation/Xcode/swift-packages) · [SpriteKit](https://developer.apple.com/documentation/spritekit) |
| React Native app or Cocos Creator game | Start by testing the existing JavaScript/TypeScript package in release builds. Check binary WebSocket payloads, UTF-8 APIs, package resolution, and operation with code generation disabled. | Test React Native on Hermes and Cocos on its Android and iOS runtime. Publish a support claim once both delivery and replay pass on devices. [React Native runtimes](https://reactnative.dev/docs/javascript-environment) · [Cocos scripting](https://docs.cocos.com/creator/3.8/manual/en/scripting/setup.html) |
| Flutter / Flame app or game | Package the existing Dart FFI binding with the native library and measure it in a Flutter release build. | Check Android, iOS, and web separately if the app targets all three. [Flutter Games Toolkit](https://docs.flutter.dev/resources/games-toolkit) |

Roblox needs its own integration design. Prove a supported, ordered binary delivery path in a published experience before committing to a Luau client. The documented `HttpService` examples include server-side HTTP and a Studio streaming API. [Roblox HttpService](https://create.roblox.com/docs/reference/engine/classes/HttpService)

## Implementation milestones

| Area | Completed | Next verification |
| --- | --- | --- |
| Wire compatibility | Shared fixtures and the [120-frame comparison](./benchmarks.md) | Extend malformed-input and recovery tests on each runtime. |
| C# and Unity | Managed codec, alpha packages, demo project and live TypeScript-to-.NET stream | Install in a clean Unity project. Test IL2CPP builds with stripping on Android and iOS. |
| C++ and Unreal | C++20 codec, desktop fixtures and sanitizer checks | Test MSVC and x64. Verify the engine adapter in a packaged Unreal build. |
| Mobile bindings | Java, Swift and Dart desktop bindings share the C++ core | Package native libraries, verify lifecycle and reconnect behavior, then measure on physical devices. |
| Godot, React Native and Cocos | Candidate integrations identified | Validate a Godot extension and run JavaScript replay in release builds on target devices. |

## Shared contract for every decoder

- **Keep wire state separate from game state.** Mirror node IDs, key IDs, map slots, deletion holes, key refcounts, and ID reuse. Keep stable gameplay IDs in the application payload. Wire IDs belong to a session and may be recycled.
- **Preserve all value distinctions.** Use explicit representations for `null`, `undefined`, absent fields, empty containers, bytes, and dates. Preserve number encoding semantics and special floats. A plain JSON round trip loses some of these cases.
- **Match UTF handling and declarations.** Test UTF-8 decoding, UTF-16-unit lengths in short and pooled strings, supplementary code points, key escaping, declared-string indices, and matching fingerprints. Install a fresh snapshot when the stream switches declaration sets.
- **Treat replay as an ordered stream.** Parse one framed message at a time and maintain one decoder per independent stream. Reconnect by installing a new snapshot when continuity is unknown. The optional epoch identifies snapshot sessions. For continuity within a session, use a reliable ordered transport or add sequencing in the application protocol.
- **Match recovery and notification behavior.** Report a stable error category and whether a fresh snapshot is required. Keep a healthy session on a rejected pre-install snapshot header where the reference does. After partial replay fails, stop applying deltas and replace the replica from a fresh snapshot. Dispatch change callbacks only after successful frame application and in wire order.
- **Keep engine adapters thin.** Decode and apply to one authoritative replica, then dispatch changes on the host's game or UI thread. Gameplay bindings and typed models can be added without changing packet bytes.

The [wire format](./spec.md) defines the byte layout. The [TypeScript API reference](./api.md) describes replay callbacks and error recovery.

## Release verification

| Gate | What to verify |
| --- | --- |
| Fixture parity | Compare state after every frame. Verify Unicode, numeric boundaries, undefined, map compaction, array shifts, ID reuse, old-value payloads, stale epochs, both snapshot declaration modes, and late joins. Run valid and malformed cases from a frozen fixture set. |
| Runtime resilience | Test frame truncation, invalid counts, bounded memory and nesting, malformed UTF-8, recovery after a failed frame, and repeated connection or snapshot reset. Run native memory checks and fuzz tests in each port's CI. |
| Interoperability | Replay an identical TypeScript-generated trace into all clients. Use a binary WebSocket sample for transport integration and a fixture reader for repeatable CI. Exercise mixed-version SDKs that claim the same wire contract. |
| Performance | Report snapshot time, p50/p95 decode-and-apply, allocation or GC pressure, peak memory, and bytes per update. Separate codec work from link delay and game-thread dispatch. Test movement-heavy updates, entity churn, and reconnect bursts on a reference desktop and a mid-range mobile device before setting a performance budget. |
| Distribution | Install from the documented package channel into a clean consumer project. Test engine exports and supported release configurations. Ship samples, tested target versions, and the fixture version with every SDK release. |
