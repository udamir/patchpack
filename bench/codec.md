# JavaScript codec comparison

Apple M5 Pro, arm64, Node 26.13.1, V8 14.6.202.34-node.40. Baseline `794825f` and the working tree were bundled as ES2020 ESM. **Only encoding and decoding are timed.** All PatchPack modes produced byte-for-byte identical frames.

## Choosing an API

- Keep `encode` for arbitrary JSON Patch input. Its median encode time fell by 4–5% here. JSON encoded these full patch objects faster, with 13–15 times the traffic.
- Use `encodePrepared` for known fields with arbitrary scalar values. On this workload the optimized version encoded 1.29× and 1.45× as fast as the baseline. Ordinary `decode` returned the complete patch list at 1.71× and 1.79× baseline speed in these runs.
- Use [prepared byte pairs](../docs/api.md#prepared-byte-pairs) when the application already has indexed byte values. With reusable buffers, ordered encode/decode reached 10.42×/10.28× the old prepared API. Shuffled results were 13.06×/9.86×. **A sustained 10× decode gain across workloads is unproven.** Both pair rows use the same decoder. The small differences between them show run-to-run variation.
- Avro tuples were smallest. PatchPack pairs used 31% and 44% more bytes but retained ordinary patch addressing, ordering and compatibility. The pair API had the fastest median encode and decode in this comparison. With prepared fields, encoding was close to Colyseus, with 17% and 10% fewer bytes.

## Results

Times are **p50 / p95 nanoseconds per frame** from blocks of calls. Bytes are the mean per frame. Lower is better. A dash means no standalone decoder was available.

### Ordered

| Codec and input | Encode | Decode | Bytes |
|---|---:|---:|---:|
| PatchPack baseline, paths | 10128 / 10890 | 2034 / 2394 | 336.8 |
| PatchPack new, paths | 9641 / 10131 | 1170 / 1520 | 336.8 |
| PatchPack baseline, prepared | 1938 / 2158 | 1995 / 2301 | 336.8 |
| PatchPack new, prepared | 1503 / 1730 | 1166 / 1463 | 336.8 |
| PatchPack pairs, stable output | 210 / 250 | 200 / 211 | 336.8 |
| PatchPack pairs, reused output | 186 / 213 | 194 / 216 | 336.8 |
| Colyseus | 1588 / 1846 | — | 403.6 |
| JSON patches | 4003 / 4361 | 7023 / 7376 | 5031.8 |
| JSON tuples | 578 / 667 | 822 / 1134 | 546.3 |
| MessagePack patches | 11930 / 12779 | 11873 / 12400 | 3764.0 |
| MessagePack tuples | 682 / 748 | 547 / 647 | 261.6 |
| msgpackr patches | 7388 / 8398 | 11085 / 11557 | 3958.0 |
| msgpackr tuples | 654 / 746 | 518 / 606 | 261.6 |
| CBOR patches | 9827 / 10421 | 11132 / 11488 | 4016.9 |
| CBOR tuples | 872 / 1245 | 525 / 591 | 322.2 |
| Notepack patches | 16014 / 16586 | 12021 / 12476 | 3764.0 |
| Notepack tuples | 877 / 1166 | 433 / 495 | 261.6 |
| Avro tuples | 380 / 526 | 277 / 342 | 257.8 |

### Shuffled

| Codec and input | Encode | Decode | Bytes |
|---|---:|---:|---:|
| PatchPack baseline, paths | 10830 / 11415 | 2557 / 2911 | 385.4 |
| PatchPack new, paths | 10428 / 10923 | 1425 / 1790 | 385.4 |
| PatchPack baseline, prepared | 2585 / 2975 | 2533 / 2853 | 385.4 |
| PatchPack new, prepared | 1780 / 2131 | 1414 / 1709 | 385.4 |
| PatchPack pairs, stable output | 228 / 293 | 251 / 280 | 385.4 |
| PatchPack pairs, reused output | 198 / 241 | 257 / 275 | 385.4 |
| Colyseus | 1776 / 2035 | — | 429.2 |
| JSON patches | 4071 / 4479 | 8211 / 8510 | 5064.9 |
| JSON tuples | 1142 / 1240 | 1009 / 1228 | 574.1 |
| MessagePack patches | 12662 / 13317 | 12131 / 12623 | 3798.7 |
| MessagePack tuples | 1190 / 1302 | 615 / 725 | 287.1 |
| msgpackr patches | 7543 / 8330 | 11288 / 11624 | 3992.7 |
| msgpackr tuples | 1103 / 1241 | 606 / 801 | 287.1 |
| CBOR patches | 10072 / 10613 | 11331 / 11892 | 4031.5 |
| CBOR tuples | 1074 / 1431 | 602 / 667 | 327.2 |
| Notepack patches | 16706 / 17448 | 12453 / 13016 | 3798.7 |
| Notepack tuples | 1478 / 1890 | 607 / 671 | 287.1 |
| Avro tuples | 493 / 653 | 303 / 401 | 267.9 |

## Workload and interpretation

Each scenario has 4,096 units and 120 frames. Each frame has one tick and 48 distinct movers with two unsigned byte coordinates, or 97 replacements. Ordered frames visit consecutive IDs with predictable values. Shuffled frames use a seeded generator for both IDs and coordinates, so both locality and value distribution change. These measurements do not predict performance on strings, floating-point positions or structural churn.

Paths and prepared fields both decode to JSON Patch arrays. Pair decoding writes 48 words to caller-owned storage and exposes the tick separately. The optimized scalar loop handles short typed addresses and byte integers directly, then falls back to the full parser for other operations. The pair loop also avoids per-field objects, path construction and repeated handle checks. Preparing paths, packing input, converting output, snapshot setup, diffing, transport and application are excluded. Include those costs separately if the application has to convert data every frame.

Competitors encode either the same patch objects or a compact flat array of integers `[tick, id, x, y, ...]` with an agreed interpretation. JSON includes UTF-8 conversion. The libraries were @msgpack/msgpack 3.1.3, msgpackr 2.1.4 and cbor-x 1.6.9 with records disabled for the latter two, notepack.io 3.0.1 and avsc 5.7.9 (array of int). Output ownership varies by library.

Colyseus Schema 5.0.52 uses number fields in a MapSchema. The harness marks all 97 fields dirty outside timing, verifies the replica separately and repeatedly encodes that dirty set with its shared writer. Its decoder applies state changes internally, so decode timing is excluded.

## Reproduce

Install root and bench dependencies as described in the [benchmark setup](README.md#setup). Run from the repository root with the baseline commit available locally.

```sh
npm --prefix bench run bench:codec
```

The runner checks snapshots, frames and decoded values before timing and writes per-process results to `bench/results/codec.json`. Set `BASELINE` to compare against another compatible Git commit. Six fresh processes run per codec and scenario, alternating launch order. The tables report the median of each process's p50 and p95 block averages, so p95 describes throughput variation across blocks.

Each block visits all 120 frames once. Warm-up and measured block counts are equal, with 100 each for paths, 250 for prepared fields, 500 for pairs and 40 for other serializers. Colyseus uses 120 warm-ups and 120 timed calls per dirty set across the 120 frames.
