# Benchmarks

Choose the measurement that matches your question. **Codec time** measures CPU work per frame. **Change-to-apply delay** also includes the modeled network and replay. The two workloads use different updates, so their packet sizes differ.

## JavaScript API comparison

In a world of 4,096 units, each frame updates 48 positions and one tick counter. **Direct batches cut median encoding time by 81% for ordered updates and 79% for shuffled updates** compared with JSON Pointer patches. All three PatchPack APIs produced identical bytes.

| JavaScript API | Encode µs | Decode µs | Bytes per frame |
| --- | ---: | ---: | ---: |
| PatchPack JSON Pointer patches | 9.857 / 10.627 | 1.173 / 1.380 | 337 / 385 |
| PatchPack direct batches | 1.852 / 2.229 | 1.175 / 1.412 | 337 / 385 |
| PatchPack prepared byte pairs | 0.203 / 0.218 | 0.194 / 0.226 | 337 / 385 |
| Colyseus Schema | 1.569 / 1.769 | — | 404 / 429 |

Each cell shows **ordered / shuffled** results across six runs. Times are medians per frame. Patch application is excluded, so Colyseus has no separate decode time here.

Direct batches include queueing the writes. Colyseus starts with changes already tracked. Prepared byte pairs reuse buffers and require two unsigned bytes per object. They decode into packed values instead of JSON Patch objects.

The ordered trace moves consecutive units. The shuffled trace selects distinct units and coordinates with a seeded generator. Each run verifies the encoded packets and decoded values before timing. These measurements average calls within blocks. The language comparison below times individual calls on the ordered trace.

To reproduce the comparison after installing the root and benchmark dependencies, run the following commands from the repository root.

```sh
pnpm build
PP_SUMMARY=1 node bench/scripts/codec.mjs
```

## Codec time by language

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

### What was measured

The [runner](https://github.com/udamir/patchpack/blob/master/clients/bench/direct.mjs) generates a TypeScript world of 4,096 units with 48 movers, two coordinates per mover and one tick counter. Each frame has 97 replacements. Each process warms up for 4,000 frames per direction and times 24,000 individual frames per direction. The runner rotates process order between rounds. Small differences near one timer increment have limited significance.

- Encode includes queuing all replacements, finishing the batch, updating sender bookkeeping, and returning an owned packet. The bindings include staging and copying across the runtime boundary.
- Decode reads packets without applying them. C++ emits 97 records to a preallocated array. C# fills a span. Java, Swift and Dart receive owned buffers of parent ID, slot and double records. JavaScript uses its existing prepared pair decoder, which writes 48 packed words plus a prefix and only handles this specific byte layout. These outputs represent the same updates with different storage costs. The timings do not establish which runtime is fastest for arbitrary patches.
- Snapshot setup, registration, fixture conversion, replay, validation, and networking are outside the timed regions. A separate mixed packet exercises a fractional replacement, escaped path, child insertion and removal with an old value. The benchmark does not estimate structural churn, full game ticks, Unity IL2CPP or mobile performance.

## Game stream over a limited connection

One game-stream run with 4,096 starting objects and 120 updates at 20 per second. Total traffic includes the initial snapshot. The p95 delay is modeled at 256 kb/s with 40 ms of one-way latency.

| Codec | Avg. per update | Total traffic | p95 change-to-apply |
| --- | ---: | ---: | ---: |
| PatchPack | 541 B | 120.3 KiB | 57.8 ms |
| Colyseus Schema | 569 B | 158.6 KiB | 58.8 ms |
| JSON (UTF-8) | 6.5 KiB | 953.0 KiB | 18.0 s |
| MessagePack | 5.1 KiB | 716.7 KiB | 13.1 s |
| CBOR | 5.2 KiB | 727.7 KiB | 13.3 s |

PatchPack used 24% less total traffic than Colyseus Schema in this run. The modeled p95 delay differed by 1 ms. [Full benchmark suite](https://github.com/udamir/patchpack/blob/master/bench/RESULTS.md)

In the [game stream demo](./game-stream.md), movement shares the stream with combat, projectiles and pickups. Start playback, change the bandwidth and compare the delay and cumulative traffic charts. When updates arrive faster than the link can send them, queued data adds delay to later messages.

## Reproduce the codec run

Build the JavaScript, .NET and native clients using the [macOS build instructions](https://github.com/udamir/patchpack/tree/master/clients). From the repository root, run

```sh
DOTNET_TieredCompilation=0 node clients/bench/direct.mjs
```

The runner checks packet equality before timing. Disabling .NET tiered compilation keeps the short sampling window on optimized code.
