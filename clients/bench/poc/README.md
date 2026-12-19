# Encoding and decoding without applying patches

This experiment isolates the codec on macOS arm64. **No timed operation applies a patch to a client replica.** The [earlier six-client measurements](../README.md) include direct replay and answer a different question.

## Results

The wire-compatible PoCs cleared 10× against the general JS API for both directions on the ordered workload. The gain comes mainly from knowing the input shape and caching paths. **There is no general 10× language advantage.** The same restricted JS codec is competitive with the native versions.

Median ns per frame with default runtime settings. The native named decoders use four-record blocks and fall back to scalar parsing. C++ also tests a mixed-width loop. The C# scalar named decoder skips the four-record attempt.

| API or PoC | Ordered encode | Ordered decode | Shuffled encode | Shuffled decode |
| --- | ---: | ---: | ---: | ---: |
| General JS, owned bytes and JSON Patch objects | 1,942 | 1,849 | 2,598 | 2,343 |
| Existing C++ prepared encoder | 703 | — | 1,098 | — |
| Existing C# prepared encoder | 1,400 | — | 1,736 | — |
| Paired C++, owned bytes and named replacements | 81 | 124 | 81 | 408 |
| Paired C#, owned bytes and named replacements | 91 | 181 | 96 | 671 |
| C++ mixed-width named decoder | — | 282 | — | 281 |
| C# scalar named decoder | — | 575 | — | 656 |

With 97 named results, ordered C++ reached 24.1× encode and 14.9× decode. C# reached 21.4× and 10.2×. The C# decode margin is small, and the slowest process p50 was 187.5 ns. Shuffled decode reached 8.3× in the mixed-width C++ loop and 3.6× in the C# scalar loop. Average frame sizes were 336.8 and 385.4 bytes.

### Matching packed inputs and reusable outputs

| PoC | Ordered encode | Ordered decode | Shuffled encode | Shuffled decode |
| --- | ---: | ---: | ---: | ---: |
| JS scalar pairs | 92 | 92 | 108 | 108 |
| C++ scalar pairs | 57 | 289 | 56 | 296 |
| C++ four-record decode | — | 60 | — | 323 |
| C++ mixed-width decode | — | 210 | — | 208 |
| C# scalar pairs | 74 | 467 | 78 | 537 |
| C# four-record decode | — | 77 | — | 552 |

C++ and C# both surpass the 10× target against general JS for ordered inputs with reusable buffers. Against similarly specialized JS the largest ordered gains are about 1.6× for C++ encoding and 1.5× for C++ decoding. JS wins shuffled decode. A faster native data structure alone does not guarantee a faster codec.

### Production direction

1. Introduce a decode-only API that can write ordered scalar replacements into a caller-provided span. Keep the existing stateful replay API separate. Precompute field paths when the schema is bound and invalidate cached paths when topology changes.
2. Offer a batch writer with explicit byte ownership. Start with a destination span and an owned-copy convenience method. Preserve the current wire format. A borrowed buffer is safe only while the caller owns its lifetime.
3. Detect regular runs and decode four records together when validation succeeds. Use a scalar or mixed-width fallback for irregular records. The PoCs currently require the entire frame to follow one shape. Production must support arbitrary frame counts, slot indices, epochs, wider values, missing fields, structural changes and malformed inputs before enabling this automatically.
4. Keep the incompatible fixed-record experiment separate. Ordered C++ took 6.6 ns to encode and 14.8 ns to decode that 193-byte layout. The input is already laid out like the payload, so this is primarily a memory-copy benchmark. It cannot replace general PatchPack without a negotiated protocol change.

### .NET tier sensitivity

A second six-process run set `DOTNET_TC_CallCountingDelayMs=0` to start JIT promotion earlier. C# general encoding dropped from 1,400 to 402 ns on ordered data. The block decoder with named output moved from 181 to 168 ns. Shuffled scalar decoding moved from 537 to 110 ns for packed output and from 656 to 346 ns for named output. The 10× shuffled target still fails for named results. Treat the runtime switch as a diagnostic experiment. Verify steady-state throughput and startup separately in the actual game host before choosing JIT settings.

## Measurement contract

- Node 26.13.1 uses the built ESM package. The general reference times `encodePrepared` and `decode` on separate sessions. `decodeState` initializes the address table before timing. The reference returns 97 JSON Patch objects.
- C++20 with Apple Clang 21 at -O3 and C# on .NET 10.0.16 Release use the existing prepared encoders for the baseline. Their public decoders update state, so only isolated PoC decoders enter this comparison. The encoders maintain their own session bookkeeping. No benchmark invokes `apply`, `ApplyBound`, a listener or a game loop.
- The paired codecs handle one small tick and 48 consecutive pairs of X and Y replacements on a stable typed schema. Each input record contains a 16-bit node ID and two 8-bit values. IDs range from 2 through 4,097. The sender knows the layout before encoding. The benchmark excludes field preparation, input packing, snapshot setup, validation against expected results and transport. Runtime tag, range and bounds checks are included.
- The ordered workload moves consecutive units. The shuffled workload samples distinct IDs and random X and Y values with a seeded generator. Shuffling breaks up runs of matching integer widths and reduces locality. Both cycle through 120 frames with 97 changes each. All compatible encoders must reproduce the exact JS packet. Decoders must reproduce each frame's ordered values, IDs and tick. Named outputs also check every path. Tests include all-wide values, truncations and corrupt tags. The two profiles do not establish compatibility for arbitrary streams.
- `ownedEncode` copies the prefix into a separate byte array. `pairEncode` uses caller-owned scratch. `pairDecode`, `blockDecode` and `mixedDecode` return the tick plus 48 packed ordered records in reusable memory. Named decoding expands them to 97 replacements with precomputed JSON Pointer strings, an implicit replace opcode and a new array or vector. C++ string views borrow the path table. C# holds string references. The packed buffers are overwritten on reuse and must be discarded on failure.
- The fixed-record experiment uses a separate 193-byte protocol, a tick byte and 48 little-endian 32-bit words. Its input already matches its output layout. It measures the lower bound for validation and copying and is excluded from PatchPack speedups.
- Six fresh processes per implementation per workload cover all launch orders. Each measures 500 consecutive blocks of 120 calls after warm-up. The tables report the median across process p50s. p95 refers to the distribution of **block averages**, not individual-call tail latency. Timing 120 calls amortizes the clock cost. For each option see the [per-process statistics](results.csv) for spread and p95.

## CPU profiles

Separate from the timed runs, macOS `sample` captured the C++ loops at 1 ms intervals for two seconds. Microsoft `dotnet-trace` collected sampled managed stacks. Inlining and JIT tier changes limit attribution to individual source lines.

- In C++ prepared encoding, JSON assignment, destruction and the JSON destructor accounted for 328, 173 and 151 top-of-stack samples. Header and varint emission accounted for 263 and 235. The paired encoder bypasses JSON value mutation and uses overlapping bounded word stores. Only the valid output prefix is exposed.
- In the C++ named decoder, the replacement builder had 560 top-of-stack samples. The two four-record checks had 489 combined. The block decoder validates masks before consuming a run of equal-width fields. A separate mixed-width decoder determines lengths from high bits and checks canonical tags. It has a scalar fallback for small IDs and short tails.
- In C# prepared encoding, 91.3% of exclusive samples landed inside `EncodePrepared` and 2.74% in memory moves. Copy elimination alone cannot explain a tenfold improvement. In the named decoder, 57.4% landed in parsing and 39.2% in the replacement builder. Allocating 97 named results costs 1,576 managed bytes per frame. The runner asserts zero measured allocations for the reusable C# paired paths.
- Managed warm-up matters. This harness allows tier promotion before measuring the general encoder. Even after warm-up the default benchmark can include lower JIT tiers. Compare implementations within this run.

## Reproduce

From the repository root, use Node 26, the .NET 10 SDK, Apple Clang and the pinned nlohmann/json header. The [native build](../build.sh) also downloads this header. For an isolated build use the following commands.

```sh
pnpm build
export PP_BUILD="$PWD/clients/bench/.build"
mkdir -p "$PP_BUILD"
curl -fsSL https://raw.githubusercontent.com/nlohmann/json/v3.12.0/single_include/nlohmann/json.hpp -o "$PP_BUILD/json.hpp"
node clients/bench/poc/run.mjs
```

The runner verifies the header hash, builds both programs and writes per-process data to `$PP_BUILD/poc-results.json`. To repeat the profiles, run each command with `mode=encode` and `mode=decode`. The decode profile uses the named block decoder.

```sh
mode=decode
PP_PROFILE=$mode "$PP_BUILD/pairs" "$PP_BUILD/ordered" &
pid=$!
sample "$pid" 2 1 -file "$PP_BUILD/$mode.sample"
wait "$pid"
PP_PROFILE=$mode dotnet-trace collect --profile dotnet-sampled-thread-time,dotnet-common \
  -o "$PP_BUILD/$mode.nettrace" -- dotnet clients/bench/poc/bin/Release/net10.0/Pairs.dll "$PP_BUILD/ordered"
dotnet-trace report "$PP_BUILD/$mode.nettrace" topN -n 10
```
