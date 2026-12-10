# patchpack vs @colyseus/schema

Node v26.13.1, Apple M5 Pro × 15; 3 interleaved fresh-process rounds per cell; 2026-12-08T12:14:55.754Z.

Time ratio = patchpack time ÷ colyseus time: **above 1 = colyseus is faster** (e.g. 3.0× = patchpack takes 3 times as long). Bytes: encoded size, lower is better.
pp baseline = patchpack@0.4.2 from npm (`patchpack-042` alias); pp current = the working-tree build (`../dist/index.mjs`).
Patchpack is the typed (schema) mode, like colyseus; `ᵘ` marks cells where only the untyped mode (`new PatchPack()`) passes parity and is shown instead. FAIL = neither mode reproduces the input.

What each timing includes:
- **state encode** — colyseus: `encoder.encodeAll()` on a state whose change tracking already exists. patchpack: `encodeState(state, true, false)` on an instance whose schema was built by an earlier encode (types included in the output).
- **state decode** — colyseus: `new Decoder(new State()).decode(bytes)`, which builds Schema instances. patchpack: `decodeState(bytes)` on a client instance, which rebuilds its node tree and returns plain objects.
- **delta encode** — colyseus: the mutation on the Schema state (setter / `MapSchema.set` / `ArraySchema.push|splice`, which records the change) + `encoder.encode()` + `encoder.discardChanges()`, one `encode()` per change. patchpack: `encodePatch(patch)` on the equivalent, precomputed JSON patch; producing that patch (an observable state, a diff) is not included.
- **delta decode** — colyseus: `decoder.decode(delta)`, which also applies the change to the client's Schema state. patchpack: `decodePatch(bytes)`, which returns the JSON patch and updates the client's node tree but does not apply the patch to any client-side state object.
- Neither side's time includes building the initial state or the per-iteration setup (fresh primed encoder/decoder), which runs untimed in `beforeEach`.

### Full state (bytes per state)

| scenario | colyseus | pp baseline | ratio | pp current | ratio | bytes colyseus | bytes pp baseline | bytes pp current |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| state/tiny/encode | 28.0 µs ±1.5% | 67.8 µs | **2.42×** | 8.33 µs | 0.30× | 7,795 | 7,232 | 6,820 |
| state/tiny/decode | 79.8 µs ±0.9% | 29.1 µs | 0.37× | 6.13 µs | 0.08× | 7,795 | 7,232 | 6,820 |
| state/small/encode | 273.0 µs ±2.3% | 813.1 µs | **2.98×** | 78.0 µs | 0.29× | 82,985 | 73,484 | 67,712 |
| state/small/decode | 750.3 µs ±0.8% | 275.5 µs | 0.37× | 56.7 µs | 0.08× | 82,985 | 73,484 | 67,712 |
| state/large/encode | 2.60 ms ±1.1% | 48.9 ms | **18.85×** | 717.2 µs | 0.28× | 836,819 | 736,972 | 677,087 |
| state/large/decode | 9.75 ms ±1.2% | 2.93 ms | 0.30× | 654.5 µs | 0.07× | 836,819 | 736,972 | 677,087 |
| state/deep/encode | 231.8 µs ±1.4% | 570.8 µs | **2.46×** | 53.1 µs | 0.23× | 35,824 | 28,982 | 24,275 |
| state/deep/decode | 995.8 µs ±1.4% | 274.5 µs | 0.28× | 53.2 µs | 0.05× | 35,824 | 28,982 | 24,275 |

### Delta stream, 1 000 changes on chat 50 users / 1 000 messages (time and bytes per change)

| scenario | colyseus | pp baseline | ratio | pp current | ratio | bytes colyseus | bytes pp baseline | bytes pp current |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| stream/mixed/encode | 809 ns ±0.7% | FAIL | – | 177 ns | 0.22× | 36.5 | – | 31.2 |
| stream/mixed/decode | 791 ns ±0.7% | FAIL | – | 108 ns | 0.14× | 36.5 | – | 31.2 |
| stream/primitive/encode | 307 ns ±0.6% | 2.06 µs | **6.72×** | 141 ns | 0.46× | 16.7 | 17.7 | 15.4 |
| stream/primitive/decode | 182 ns ±1.0% | 257 ns | **1.41×** | 62 ns | 0.34× | 16.7 | 17.7 | 15.4 |

### Delta latency vs state size (state of n users + n messages, 50 changes per sample; time and bytes per change)

| scenario | colyseus | pp baseline | ratio | pp current | ratio | bytes colyseus | bytes pp baseline | bytes pp current |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| scale/replace-text/100/encode | 592 ns ±0.2% | 671 ns | **1.13×** | 159 ns | 0.27× | 13.8 | 14.8 | 12.8 |
| scale/replace-text/100/decode | 210 ns ±1.8% | 953 ns | **4.54×** | 157 ns | 0.75× | 13.8 | 14.8 | 12.8 |
| scale/replace-text/1000/encode | 592 ns ±2.9% | 5.45 µs | **9.20×** | 160 ns | 0.27× | 14.8 | 15.8 | 12.8 |
| scale/replace-text/1000/decode | 206 ns ±2.5% | 5.81 µs | **28.22×** | 143 ns | 0.69× | 14.8 | 15.8 | 12.8 |
| scale/replace-text/10000/encode | 748 ns ±3.5% | 49.8 µs | **66.54×** | 190 ns | 0.25× | 14.8 | 15.8 | 12.8 |
| scale/replace-text/10000/decode | 278 ns ±3.2% | 54.7 µs | **196.43×** | 173 ns | 0.62× | 14.8 | 15.8 | 12.8 |
| scale/push/100/encode | 1.89 µs ±3.3% | 3.50 µs | **1.85×** | 367 ns | 0.19× | 81.3 | 76.3 | 70.0 |
| scale/push/100/decode | 1.08 µs ±3.3% | 1.65 µs | **1.53×** | 315 ns | 0.29× | 81.3 | 76.3 | 70.0 |
| scale/push/1000/encode | 2.15 µs ±1.1% | 21.3 µs | **9.91×** | 643 ns | 0.30× | 86.5 | 80.5 | 71.5 |
| scale/push/1000/decode | 1.36 µs ±1.3% | 8.18 µs | **6.02×** | 726 ns | 0.53× | 86.5 | 80.5 | 71.5 |
| scale/push/10000/encode | 6.59 µs ±2.6% | 202.7 µs | **30.76×** | 613 ns | 0.09× | 87.5 | 81.5 | 72.5 |
| scale/push/10000/decode | 1.19 µs ±0.8% | 74.6 µs | **62.91×** | 540 ns | 0.46× | 87.5 | 81.5 | 72.5 |
| scale/remove-mid/100/encode | 1.05 µs ±0.8% | 507 ns | 0.48× | 175 ns | 0.17× | 5.0 | 4.0 | 3.0 |
| scale/remove-mid/100/decode | 1.19 µs ±3.2% | 941 ns | 0.79× | 200 ns | 0.17× | 5.0 | 4.0 | 3.0 |
| scale/remove-mid/1000/encode | 5.26 µs ±0.4% | 5.03 µs | 0.96× | 509 ns | 0.10× | 8.0 | 8.0 | 5.0 |
| scale/remove-mid/1000/decode | 5.03 µs ±2.1% | 7.65 µs | **1.52×** | 448 ns | 0.09× | 8.0 | 8.0 | 5.0 |
| scale/remove-mid/10000/encode | 108.3 µs ±4.2% | 49.0 µs | 0.45× | 3.78 µs | 0.03× | 8.0 | 8.0 | 5.0 |
| scale/remove-mid/10000/decode | 69.6 µs ±1.1% | 74.0 µs | **1.06×** | 3.73 µs | 0.05× | 8.0 | 8.0 | 5.0 |
| scale/remove-user/100/encode | 517 ns ±1.9% | 726 ns | **1.41×** | 217 ns | 0.42× | 4.0 | 4.0 | 3.0 |
| scale/remove-user/100/decode | 360 ns ±1.5% | 1.53 µs | **4.25×** | 147 ns | 0.41× | 4.0 | 4.0 | 3.0 |
| scale/remove-user/1000/encode | 551 ns ±0.7% | 2.08 µs | **3.78×** | 235 ns | 0.43× | 6.0 | 6.0 | 4.0 |
| scale/remove-user/1000/decode | 407 ns ±0.7% | 10.8 µs | **26.62×** | 117 ns | 0.29× | 6.0 | 6.0 | 4.0 |
| scale/remove-user/10000/encode | 764 ns ±3.8% | 18.8 µs | **24.58×** | 261 ns | 0.34× | 6.0 | 6.0 | 4.0 |
| scale/remove-user/10000/decode | 868 ns ±0.3% | 100.8 µs | **116.05×** | 135 ns | 0.15× | 6.0 | 6.0 | 4.0 |
| scale/replace-status/100/encode | 578 ns ±1.5% | 711 ns | **1.23×** | 204 ns | 0.35× | 12.8 | 13.8 | 11.8 |
| scale/replace-status/100/decode | 220 ns ±2.6% | 555 ns | **2.52×** | 160 ns | 0.72× | 12.8 | 13.8 | 11.8 |
| scale/replace-status/1000/encode | 571 ns ±1.3% | 1.60 µs | **2.80×** | 213 ns | 0.37× | 14.8 | 15.8 | 12.8 |
| scale/replace-status/1000/decode | 220 ns ±1.2% | 2.10 µs | **9.54×** | 157 ns | 0.71× | 14.8 | 15.8 | 12.8 |
| scale/replace-status/10000/encode | 803 ns ±7.1% | 11.8 µs | **14.65×** | 264 ns | 0.33× | 14.8 | 15.8 | 12.8 |
| scale/replace-status/10000/decode | 303 ns ±5.2% | 18.5 µs | **60.95×** | 180 ns | 0.60× | 14.8 | 15.8 | 12.8 |

### Growth with state size (time per change at n=10000 ÷ n=100; ~1 = independent of state size)

| operation | colyseus | pp baseline | pp current |
|---|---:|---:|---:|
| replace-text encode | 1.3× | 74.1× | 1.2× |
| replace-text decode | 1.3× | 57.4× | 1.1× |
| push encode | 3.5× | 57.9× | 1.7× |
| push decode | 1.1× | 45.3× | 1.7× |
| remove-mid encode | 103.2× | 96.7× | 21.6× |
| remove-mid decode | 58.7× | 78.7× | 18.7× |
| remove-user encode | 1.5× | 25.9× | 1.2× |
| remove-user decode | 2.4× | 66.0× | 0.9× |
| replace-status encode | 1.4× | 16.5× | 1.3× |
| replace-status decode | 1.4× | 33.2× | 1.1× |

Summary:

- patchpack baseline (0.4.2): colyseus faster in **32 of 40** comparable scenarios; geometric-mean time ratio 4.18×; 2 scenarios not comparable (patchpack FAIL or not timed).
- patchpack current: colyseus faster in **0 of 42** comparable scenarios; geometric-mean time ratio 0.24×.
- patchpack baseline (0.4.2) bytes: colyseus smaller in **7 of 20** comparable encodings; geometric-mean size ratio (patchpack ÷ colyseus) 0.98×.
- patchpack current bytes: colyseus smaller in **0 of 21** comparable encodings; geometric-mean size ratio (patchpack ÷ colyseus) 0.79×.

