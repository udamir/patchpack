# PatchPack client benchmark

For encode and decode timings without application, see [direct object locations](direct.md).


For encoding and decoding in isolation, see [the codec-only profiles and PoCs](poc/README.md). The historical measurements below include application to a live replica.

C# took **13% less time to encode prepared updates** and **26% less time to replay** than Node.js at p50 on this workload. C++ and the three bindings were faster still. The bindings measure the same C++ codec plus the costs of their language boundary and array ownership.

## Ordered updates

Median of six fresh-process p50 and p95 measurements, in microseconds per 97-operation frame. The ranges show the minimum and maximum p50 across those processes. Smaller is faster.

| Client API | Encode p50 | Range | Encode p95 | Replay p50 | Range | Replay p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| C++20 | 0.750 | 0.750–0.792 | 0.833 | 0.541 | 0.500–0.541 | 0.584 |
| Swift over C | 0.792 | 0.750–0.792 | 0.875 | 0.520 | 0.500–0.542 | 0.584 |
| Dart AOT over FFI | 0.792 | 0.791–0.833 | 0.875 | 0.563 | 0.542–0.583 | 0.625 |
| Java over JNI | 1.000 | 0.958–1.000 | 1.084 | 0.666 | 0.666–0.667 | 0.709 |
| C# Release | 1.420 | 1.420–1.460 | 1.560 | 1.120 | 1.080–1.170 | 1.210 |
| JavaScript | 1.625 | 1.625–1.750 | 1.917 | 1.521 | 1.500–1.583 | 1.708 |

The C++ and Swift replay ranges overlap. The difference is below one observed clock step of about 0.042 µs. Avoid ranking the native bindings by such small gaps.

Every API produced the same **43,988-byte snapshot** and **120 byte-identical updates averaging 336.8 bytes**. The fixture moves 48 of 4,096 units per update with two coordinates and one tick counter. Each runner checks replay against the reference state. The C# and JS checks inspect each moving unit per frame. Native clients check each frame's bytes, the final world, late join and the world after timed replay.

## Method

Follow [the client build instructions](../README.md). The [runner](compare.mjs) rotates the launch order across six rounds. Each process warms up for 4,000 calls and measures 24,000 individual operations with its runtime's monotonic clock. The workload cycles through the 120 prebuilt batches. Per-call timer overhead is included. This is a desktop codec latency test. It excludes path and handle setup, generating updates, exporting JSON, application listeners, network and rendering.

JavaScript and C# use prepared replacements. The other APIs pass packed handle/value pairs with 32-bit integer inputs. Each call returns an owned byte array. Replay updates resident state. Java, Swift and Dart keep that state in the C++ library. Reading it back into application-language objects would cost extra. These numbers measure their public streaming paths and cannot predict independent language implementations, generic JSON conversion costs, or device performance.

Tested on macOS 26.3 arm64 with Node 26.13.1, .NET 10.0.16, Apple Clang 21.0.0 (-O3), Swift 6.3.3 (-O), Corretto 21.0.13.1 and Dart 3.14.4 AOT.

## C# profile and changes

The macOS process sample showed GC marking, relocation and sweeping during the allocation-heavy benchmark. JIT code in that sample did not provide reliable method-level attribution. The allocation counter and successive Release runs helped isolate the streaming costs.

| C# path | Previous p50 | Optimized p50 | Change |
| --- | ---: | ---: | ---: |
| Prepared encode | 3.88 µs | 1.42 µs | 2.73× faster |
| Direct replay | 3.88 µs | 1.12 µs | 3.46× faster |

- Prepared integer runs write directly into one reserved span. The writer validates session and node lifetime, flushes before a general value, and returns a separate owned frame. The workload allocated 365 managed bytes per encode, including the output.
- A first integer replay loop with dictionary lookup measured 1.88 µs. Indexing the bounded node ID space directly and reusing immutable integer boxes brought replay down to about 1.1 µs. The decoder resumes the fast path after other values. Listeners and patch materialization continue through the ordered general path.
- All six C# runs reported **zero managed replay bytes** for cached integers with no listener. A separate allocation assertion covers 1,000 repeated calls. This excludes larger values, string and subtree updates, and callbacks.
- [The broader comparison](../dotnet/README.md#javascript-and-c-comparison) includes slower C# operations. In particular, snapshot encode p95 increased from 5.10 ms in the earlier run to 7.45 ms, despite lower allocation per snapshot. This is an observed regression across runs. Its cause has not been isolated.
