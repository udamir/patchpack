# Direct object locations across PatchPack clients

Each sender resolves the parent container once and reuses its location. The numeric hot path writes a field slot and value without walking a JSON Pointer or looking up a field name. All clients use the same PatchPack wire format. Java, Swift and Dart call the C++ core once per frame. C# uses the managed Unity package.

## Results

Median of three desktop runs on macOS arm64. Times are **microseconds per frame**, lower is better. The 120 reference packets averaged **336.82 bytes** and ranged from 243 to 387 bytes. All senders matched every byte.

| Runtime | Encode p50 | Encode p95 | Decode p50 | Decode p95 |
| --- | ---: | ---: | ---: | ---: |
| Node 26.13.1 | 1.875 | 2.125 | 0.250 | 0.292 |
| C++20 | 1.000 | 1.042 | 0.458 | 0.500 |
| Java 21 JNI | 1.042 | 1.917 | 0.709 | 1.417 |
| Swift 6.3.3 | 1.458 | 1.583 | 0.500 | 0.584 |
| Dart 3.14.4 AOT | 1.208 | 1.250 | 0.583 | 0.625 |
| C# .NET 10 | 1.330 | 1.460 | 0.380 | 0.460 |

C++ encoded 1.88 times as many frames per second as Node at the median. Node decoded fastest with a specialized layout. C# decoded into a caller-owned span with zero measured managed allocation. The C# integer replay allocation test runs separately.

## What was measured

The [runner](direct.mjs) generates a TypeScript world of 4,096 units with 48 movers, two coordinates per mover and one tick counter. Each frame has 97 replacements. Each process warms up for 4,000 frames per direction and times 24,000 individual frames per direction. The runner rotates process order between rounds. Small differences near one timer increment have limited significance.

- Encode includes queuing all replacements, finishing the batch, updating sender bookkeeping, and returning an owned packet. The bindings include staging and copying across the runtime boundary.
- Decode reads packets without applying them. C++ emits 97 records to a preallocated array. C# fills a span. Java, Swift and Dart receive owned buffers of parent ID, slot and double records. JavaScript uses its existing prepared pair decoder, which writes 48 packed words plus a prefix and only handles this specific byte layout. These outputs represent the same updates with different storage costs. The timings do not establish which runtime is fastest for arbitrary patches.
- Snapshot setup, registration, fixture conversion, replay, validation, and networking are outside the timed regions. A separate mixed packet exercises a fractional replacement, escaped path, child insertion and removal with an old value. The benchmark does not estimate structural churn, full game ticks, Unity IL2CPP or mobile performance.

## Reproduce

Follow the [build instructions](../README.md) from the PatchPack root. After building all targets, run the following command. Disabling .NET tiered compilation gives optimized code throughout the short sampling window.

```sh
DOTNET_TieredCompilation=0 node clients/bench/direct.mjs
```

The older compare.mjs harness measures prepared handles and replay and has a different scope.
