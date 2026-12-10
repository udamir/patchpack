# patchpack vs @colyseus/schema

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
| state/tiny/encode | 29.1 µs ±5.5% | 67.3 µs | **2.31×** | 8.33 µs | 0.29× | 7,795 | 7,232 | 6,820 |
| state/tiny/decode | 78.9 µs ±0.6% | 29.0 µs | 0.37× | 6.08 µs | 0.08× | 7,795 | 7,232 | 6,820 |
| state/small/encode | 277.2 µs ±2.1% | 842.1 µs | **3.04×** | 77.1 µs | 0.28× | 82,985 | 73,484 | 67,712 |
| state/small/decode | 742.9 µs ±0.9% | 275.9 µs | 0.37× | 56.6 µs | 0.08× | 82,985 | 73,484 | 67,712 |
| state/large/encode | 2.62 ms ±0.5% | 48.5 ms | **18.50×** | 726.5 µs | 0.28× | 836,819 | 736,972 | 677,087 |
| state/large/decode | 9.76 ms ±0.3% | 2.91 ms | 0.30× | 514.7 µs | 0.05× | 836,819 | 736,972 | 677,087 |
| state/deep/encode | 233.3 µs ±3.2% | 570.2 µs | **2.44×** | 52.9 µs | 0.23× | 35,824 | 28,982 | 24,275 |
| state/deep/decode | 996.4 µs ±0.7% | 273.1 µs | 0.27× | 53.2 µs | 0.05× | 35,824 | 28,982 | 24,275 |

### Delta stream, 1 000 changes on chat 50 users / 1 000 messages (time and bytes per change)

| scenario | colyseus | pp baseline | ratio | pp current | ratio | bytes colyseus | bytes pp baseline | bytes pp current |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| stream/mixed/encode | 811 ns ±0.3% | FAIL (0 ns) | – | 173 ns | 0.21× | 36.5 | – | 31.2 |
| stream/mixed/decode | 913 ns ±6.9% | FAIL (0 ns) | – | 108 ns | 0.12× | 36.5 | – | 31.2 |
| stream/primitive/encode | 301 ns ±1.0% | 2.05 µs | **6.83×** | 142 ns | 0.47× | 16.7 | 17.7 | 15.4 |
| stream/primitive/decode | 181 ns ±1.4% | 258 ns | **1.43×** | 62 ns | 0.34× | 16.7 | 17.7 | 15.4 |

### Delta latency vs state size (state of n users + n messages, 50 changes per sample; time and bytes per change)

| scenario | colyseus | pp baseline | ratio | pp current | ratio | bytes colyseus | bytes pp baseline | bytes pp current |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| scale/replace-text/100/encode | 591 ns ±0.9% | 722 ns | **1.22×** | 151 ns | 0.26× | 13.8 | 14.8 | 12.8 |
| scale/replace-text/100/decode | 213 ns ±2.3% | 962 ns | **4.52×** | 158 ns | 0.74× | 13.8 | 14.8 | 12.8 |
| scale/replace-text/1000/encode | 578 ns ±2.0% | 5.42 µs | **9.38×** | 153 ns | 0.26× | 14.8 | 15.8 | 12.8 |
| scale/replace-text/1000/decode | 207 ns ±0.5% | 5.82 µs | **28.04×** | 148 ns | 0.71× | 14.8 | 15.8 | 12.8 |
| scale/replace-text/10000/encode | 715 ns ±2.7% | 49.7 µs | **69.45×** | 188 ns | 0.26× | 14.8 | 15.8 | 12.8 |
| scale/replace-text/10000/decode | 280 ns ±2.0% | 54.6 µs | **195.29×** | 171 ns | 0.61× | 14.8 | 15.8 | 12.8 |
| scale/push/100/encode | 1.87 µs ±2.3% | 3.55 µs | **1.89×** | 373 ns | 0.20× | 81.3 | 76.3 | 70.0 |
| scale/push/100/decode | 1.07 µs ±1.4% | 1.61 µs | **1.50×** | 369 ns | 0.34× | 81.3 | 76.3 | 70.0 |
| scale/push/1000/encode | 2.19 µs ±2.8% | 21.4 µs | **9.75×** | 698 ns | 0.32× | 86.5 | 80.5 | 71.5 |
| scale/push/1000/decode | 1.37 µs ±1.9% | 8.15 µs | **5.94×** | 721 ns | 0.53× | 86.5 | 80.5 | 71.5 |
| scale/push/10000/encode | 6.48 µs ±3.1% | 201.9 µs | **31.14×** | 616 ns | 0.10× | 87.5 | 81.5 | 72.5 |
| scale/push/10000/decode | 1.18 µs ±1.9% | 74.7 µs | **63.50×** | 525 ns | 0.45× | 87.5 | 81.5 | 72.5 |
| scale/remove-mid/100/encode | 1.07 µs ±3.2% | 500 ns | 0.47× | 190 ns | 0.18× | 5.0 | 4.0 | 3.0 |
| scale/remove-mid/100/decode | 1.18 µs ±3.7% | 947 ns | 0.80× | 178 ns | 0.15× | 5.0 | 4.0 | 3.0 |
| scale/remove-mid/1000/encode | 5.22 µs ±1.1% | 5.15 µs | 0.99× | 508 ns | 0.10× | 8.0 | 8.0 | 5.0 |
| scale/remove-mid/1000/decode | 5.13 µs ±5.0% | 7.67 µs | **1.50×** | 453 ns | 0.09× | 8.0 | 8.0 | 5.0 |
| scale/remove-mid/10000/encode | 103.1 µs ±0.2% | 49.5 µs | 0.48× | 3.79 µs | 0.04× | 8.0 | 8.0 | 5.0 |
| scale/remove-mid/10000/decode | 68.8 µs ±1.1% | 73.9 µs | **1.08×** | 3.74 µs | 0.05× | 8.0 | 8.0 | 5.0 |
| scale/remove-user/100/encode | 527 ns ±1.6% | 741 ns | **1.41×** | 215 ns | 0.41× | 4.0 | 4.0 | 3.0 |
| scale/remove-user/100/decode | 367 ns ±2.8% | 1.51 µs | **4.10×** | 139 ns | 0.38× | 4.0 | 4.0 | 3.0 |
| scale/remove-user/1000/encode | 510 ns ±4.4% | 2.09 µs | **4.10×** | 227 ns | 0.44× | 6.0 | 6.0 | 4.0 |
| scale/remove-user/1000/decode | 410 ns ±1.3% | 10.9 µs | **26.48×** | 127 ns | 0.31× | 6.0 | 6.0 | 4.0 |
| scale/remove-user/10000/encode | 752 ns ±2.6% | 17.9 µs | **23.85×** | 273 ns | 0.36× | 6.0 | 6.0 | 4.0 |
| scale/remove-user/10000/decode | 880 ns ±4.0% | 100.2 µs | **113.90×** | 144 ns | 0.16× | 6.0 | 6.0 | 4.0 |
| scale/replace-status/100/encode | 570 ns ±2.0% | 627 ns | **1.10×** | 203 ns | 0.36× | 12.8 | 13.8 | 11.8 |
| scale/replace-status/100/decode | 217 ns ±0.5% | 557 ns | **2.57×** | 160 ns | 0.74× | 12.8 | 13.8 | 11.8 |
| scale/replace-status/1000/encode | 580 ns ±1.7% | 1.55 µs | **2.67×** | 217 ns | 0.37× | 14.8 | 15.8 | 12.8 |
| scale/replace-status/1000/decode | 217 ns ±1.2% | 2.11 µs | **9.74×** | 151 ns | 0.69× | 14.8 | 15.8 | 12.8 |
| scale/replace-status/10000/encode | 805 ns ±6.0% | 11.6 µs | **14.35×** | 271 ns | 0.34× | 14.8 | 15.8 | 12.8 |
| scale/replace-status/10000/decode | 330 ns ±1.3% | 18.4 µs | **55.87×** | 182 ns | 0.55× | 14.8 | 15.8 | 12.8 |

### Growth with state size (time per change at n=10000 ÷ n=100; ~1 = independent of state size)

| operation | colyseus | pp baseline | pp current |
|---|---:|---:|---:|
| replace-text encode | 1.2× | 68.8× | 1.2× |
| replace-text decode | 1.3× | 56.8× | 1.1× |
| push encode | 3.5× | 56.9× | 1.7× |
| push decode | 1.1× | 46.4× | 1.4× |
| remove-mid encode | 96.3× | 99.2× | 19.9× |
| remove-mid decode | 58.3× | 78.1× | 21.0× |
| remove-user encode | 1.4× | 24.2× | 1.3× |
| remove-user decode | 2.4× | 66.5× | 1.0× |
| replace-status encode | 1.4× | 18.4× | 1.3× |
| replace-status decode | 1.5× | 33.1× | 1.1× |

Summary:

- patchpack baseline (0.4.2): colyseus faster in **32 of 40** comparable scenarios; geometric-mean time ratio 4.17×; 2 scenarios not comparable (patchpack FAIL or not timed).
- patchpack current: colyseus faster in **0 of 42** comparable scenarios; geometric-mean time ratio 0.24×.
- patchpack baseline (0.4.2) bytes: colyseus smaller in **7 of 20** comparable encodings; geometric-mean size ratio (patchpack ÷ colyseus) 0.98×.
- patchpack current bytes: colyseus smaller in **0 of 21** comparable encodings; geometric-mean size ratio (patchpack ÷ colyseus) 0.79×.


# patchpack A/B: baseline (0.4.2) vs current

Baseline: patchpack@0.4.2 from npm (`patchpack-042` alias). Current: `../dist/index.mjs` built from the working tree.
Node v26.13.1, Apple M5 Pro × 15; 3 interleaved fresh-process rounds per cell; 2026-12-08T12:07:08.451Z.
Failing parity is timed anyway in A/B mode and marked FAIL: a speedup only counts when *current* passes parity.

| case | impl | baseline | current | speedup | range | parity baseline / current |
|---|---|---:|---:|---:|---:|---|
| state/tiny/encode | patchpack | 67.3 µs | 8.33 µs | **8.07×** | 7.95–8.19× | OK / OK |
| state/tiny/encode | patchpack-untyped | 75.8 µs | 12.6 µs | **6.01×** | 5.96–6.15× | OK / OK |
| state/tiny/decode | patchpack | 29.0 µs | 6.08 µs | **4.77×** | 4.73–4.98× | OK / OK |
| state/tiny/decode | patchpack-untyped | 52.4 µs | 13.3 µs | **3.96×** | 3.85–4.04× | OK / OK |
| state/small/encode | patchpack | 842.1 µs | 77.1 µs | **10.92×** | 10.70–10.99× | OK / OK |
| state/small/encode | patchpack-untyped | 886.3 µs | 109.2 µs | **8.12×** | 7.58–8.21× | OK / OK |
| state/small/decode | patchpack | 275.9 µs | 56.6 µs | **4.88×** | 4.65–5.07× | OK / OK |
| state/small/decode | patchpack-untyped | 514.9 µs | 120.9 µs | **4.26×** | 4.19–4.30× | OK / OK |
| state/large/encode | patchpack | 48.5 ms | 726.5 µs | **66.72×** | 66.59–68.01× | OK / OK |
| state/large/encode | patchpack-untyped | 52.7 ms | 1.09 ms | **48.40×** | 47.45–48.45× | OK / OK |
| state/large/decode | patchpack | 2.91 ms | 514.7 µs | **5.64×** | 5.56–6.17× | OK / OK |
| state/large/decode | patchpack-untyped | 6.03 ms | 1.46 ms | **4.14×** | 4.05–4.31× | OK / OK |
| state/deep/encode | patchpack | 570.2 µs | 52.9 µs | **10.78×** | 10.66–11.24× | OK / OK |
| state/deep/encode | patchpack-untyped | 616.8 µs | 69.8 µs | **8.83×** | 8.57–9.27× | OK / OK |
| state/deep/decode | patchpack | 273.1 µs | 53.2 µs | **5.14×** | 5.11–5.23× | OK / OK |
| state/deep/decode | patchpack-untyped | 408.4 µs | 101.7 µs | **4.02×** | 3.94–4.22× | OK / OK |
| stream/mixed/encode | patchpack | 0 ns | 173 ns | – | – | FAIL / OK |
| stream/mixed/encode | patchpack-untyped | 0 ns | 210 ns | – | – | FAIL / OK |
| stream/mixed/decode | patchpack | 0 ns | 108 ns | – | – | FAIL / OK |
| stream/mixed/decode | patchpack-untyped | 0 ns | 138 ns | – | – | FAIL / OK |
| stream/mixed+old/encode | patchpack | 0 ns | 236 ns | – | – | FAIL / OK |
| stream/mixed+old/encode | patchpack-untyped | 0 ns | 271 ns | – | – | FAIL / OK |
| stream/mixed+old/decode | patchpack | 0 ns | 159 ns | – | – | FAIL / OK |
| stream/mixed+old/decode | patchpack-untyped | 0 ns | 186 ns | – | – | FAIL / OK |
| stream/primitive/encode | patchpack | 2.05 µs | 142 ns | **14.44×** | 14.34–15.23× | OK / OK |
| stream/primitive/encode | patchpack-untyped | 2.08 µs | 138 ns | **15.14×** | 15.05–15.19× | OK / OK |
| stream/primitive/decode | patchpack | 258 ns | 62 ns | **4.15×** | 4.08–4.16× | OK / OK |
| stream/primitive/decode | patchpack-untyped | 403 ns | 71 ns | **5.64×** | 5.44–5.70× | OK / OK |
| stream/primitive+old/encode | patchpack | 2.17 µs | 176 ns | **12.31×** | 12.03–12.40× | OK / OK |
| stream/primitive+old/encode | patchpack-untyped | 2.19 µs | 172 ns | **12.74×** | 12.48–12.79× | OK / OK |
| stream/primitive+old/decode | patchpack | 297 ns | 91 ns | **3.27×** | 3.25–3.41× | OK / OK |
| stream/primitive+old/decode | patchpack-untyped | 451 ns | 100 ns | **4.54×** | 4.31–4.75× | OK / OK |
| scale/replace-text/100/encode | patchpack | 722 ns | 151 ns | **4.78×** | 3.75–4.91× | OK / OK |
| scale/replace-text/100/encode | patchpack-untyped | 804 ns | 142 ns | **5.68×** | 5.52–5.86× | OK / OK |
| scale/replace-text/100/decode | patchpack | 962 ns | 158 ns | **6.08×** | 5.79–6.74× | OK / OK |
| scale/replace-text/100/decode | patchpack-untyped | 1.08 µs | 148 ns | **7.30×** | 6.85–7.43× | OK / OK |
| scale/replace-text/1000/encode | patchpack | 5.42 µs | 153 ns | **35.46×** | 34.98–35.89× | OK / OK |
| scale/replace-text/1000/encode | patchpack-untyped | 5.53 µs | 157 ns | **35.21×** | 34.41–35.61× | OK / OK |
| scale/replace-text/1000/decode | patchpack | 5.82 µs | 148 ns | **39.33×** | 39.08–44.25× | OK / OK |
| scale/replace-text/1000/decode | patchpack-untyped | 6.10 µs | 160 ns | **38.04×** | 34.98–42.01× | OK / OK |
| scale/replace-text/10000/encode | patchpack | 49.7 µs | 188 ns | **263.65×** | 258.70–272.31× | OK / OK |
| scale/replace-text/10000/encode | patchpack-untyped | 49.3 µs | 201 ns | **245.33×** | 223.15–255.66× | OK / OK |
| scale/replace-text/10000/decode | patchpack | 54.6 µs | 171 ns | **318.83×** | 301.22–329.67× | OK / OK |
| scale/replace-text/10000/decode | patchpack-untyped | 56.1 µs | 258 ns | **217.53×** | 183.71–219.85× | OK / OK |
| scale/push/100/encode | patchpack | 3.55 µs | 373 ns | **9.52×** | 9.16–10.22× | OK / OK |
| scale/push/100/encode | patchpack-untyped | 4.28 µs | 540 ns | **7.92×** | 7.70–8.15× | OK / OK |
| scale/push/100/decode | patchpack | 1.61 µs | 369 ns | **4.37×** | 3.90–4.92× | OK / OK |
| scale/push/100/decode | patchpack-untyped | 1.72 µs | 552 ns | **3.12×** | 3.01–3.31× | OK / OK |
| scale/push/1000/encode | patchpack | 21.4 µs | 698 ns | **30.61×** | 27.08–32.83× | OK / OK |
| scale/push/1000/encode | patchpack-untyped | 21.7 µs | 796 ns | **27.21×** | 24.93–27.84× | OK / OK |
| scale/push/1000/decode | patchpack | 8.15 µs | 721 ns | **11.30×** | 10.54–11.54× | OK / OK |
| scale/push/1000/decode | patchpack-untyped | 8.47 µs | 895 ns | **9.46×** | 8.80–9.68× | OK / OK |
| scale/push/10000/encode | patchpack | 201.9 µs | 616 ns | **327.65×** | 308.87–340.66× | OK / OK |
| scale/push/10000/encode | patchpack-untyped | 204.9 µs | 711 ns | **288.09×** | 261.43–294.03× | OK / OK |
| scale/push/10000/decode | patchpack | 74.7 µs | 525 ns | **142.43×** | 135.20–148.24× | OK / OK |
| scale/push/10000/decode | patchpack-untyped | 82.7 µs | 711 ns | **116.38×** | 106.42–119.49× | OK / OK |
| scale/remove-mid/100/encode | patchpack | 500 ns | 190 ns | **2.62×** | 2.28–2.73× | OK / OK |
| scale/remove-mid/100/encode | patchpack-untyped | 523 ns | 186 ns | **2.82×** | 2.75–3.13× | OK / OK |
| scale/remove-mid/100/decode | patchpack | 947 ns | 178 ns | **5.32×** | 4.93–6.04× | OK / OK |
| scale/remove-mid/100/decode | patchpack-untyped | 939 ns | 177 ns | **5.31×** | 4.50–6.05× | OK / OK |
| scale/remove-mid/1000/encode | patchpack | 5.15 µs | 508 ns | **10.13×** | 9.50–10.25× | OK / OK |
| scale/remove-mid/1000/encode | patchpack-untyped | 5.09 µs | 542 ns | **9.38×** | 9.32–10.29× | OK / OK |
| scale/remove-mid/1000/decode | patchpack | 7.67 µs | 453 ns | **16.93×** | 15.70–17.13× | OK / OK |
| scale/remove-mid/1000/decode | patchpack-untyped | 7.73 µs | 466 ns | **16.60×** | 16.08–17.07× | OK / OK |
| scale/remove-mid/10000/encode | patchpack | 49.5 µs | 3.79 µs | **13.06×** | 12.87–13.37× | OK / OK |
| scale/remove-mid/10000/encode | patchpack-untyped | 49.2 µs | 3.86 µs | **12.74×** | 12.52–12.82× | OK / OK |
| scale/remove-mid/10000/decode | patchpack | 73.9 µs | 3.74 µs | **19.75×** | 18.51–19.86× | OK / OK |
| scale/remove-mid/10000/decode | patchpack-untyped | 75.5 µs | 3.82 µs | **19.75×** | 19.65–19.81× | OK / OK |
| scale/remove-user/100/encode | patchpack | 741 ns | 215 ns | **3.45×** | 3.13–3.54× | OK / OK |
| scale/remove-user/100/encode | patchpack-untyped | 739 ns | 228 ns | **3.24×** | 3.21–3.40× | OK / OK |
| scale/remove-user/100/decode | patchpack | 1.51 µs | 139 ns | **10.83×** | 9.32–13.05× | OK / OK |
| scale/remove-user/100/decode | patchpack-untyped | 1.43 µs | 148 ns | **9.65×** | 8.61–11.14× | OK / OK |
| scale/remove-user/1000/encode | patchpack | 2.09 µs | 227 ns | **9.21×** | 8.59–9.86× | OK / OK |
| scale/remove-user/1000/encode | patchpack-untyped | 2.21 µs | 272 ns | **8.15×** | 8.06–13.58× | OK / OK |
| scale/remove-user/1000/decode | patchpack | 10.9 µs | 127 ns | **85.41×** | 78.36–90.82× | OK / OK |
| scale/remove-user/1000/decode | patchpack-untyped | 10.8 µs | 135 ns | **80.10×** | 77.26–82.55× | OK / OK |
| scale/remove-user/10000/encode | patchpack | 17.9 µs | 273 ns | **65.71×** | 64.10–69.99× | OK / OK |
| scale/remove-user/10000/encode | patchpack-untyped | 19.1 µs | 422 ns | **45.35×** | 42.20–48.21× | OK / OK |
| scale/remove-user/10000/decode | patchpack | 100.2 µs | 144 ns | **697.30×** | 690.37–755.04× | OK / OK |
| scale/remove-user/10000/decode | patchpack-untyped | 102.6 µs | 207 ns | **496.56×** | 480.28–722.07× | OK / OK |
| scale/replace-status/100/encode | patchpack | 627 ns | 203 ns | **3.09×** | 3.01–3.58× | OK / OK |
| scale/replace-status/100/encode | patchpack-untyped | 806 ns | 190 ns | **4.23×** | 3.91–4.44× | OK / OK |
| scale/replace-status/100/decode | patchpack | 557 ns | 160 ns | **3.48×** | 3.12–3.78× | OK / OK |
| scale/replace-status/100/decode | patchpack-untyped | 676 ns | 154 ns | **4.40×** | 3.89–4.71× | OK / OK |
| scale/replace-status/1000/encode | patchpack | 1.55 µs | 217 ns | **7.14×** | 7.06–7.57× | OK / OK |
| scale/replace-status/1000/encode | patchpack-untyped | 1.66 µs | 222 ns | **7.49×** | 7.34–7.68× | OK / OK |
| scale/replace-status/1000/decode | patchpack | 2.11 µs | 151 ns | **14.01×** | 12.68–14.10× | OK / OK |
| scale/replace-status/1000/decode | patchpack-untyped | 2.31 µs | 160 ns | **14.41×** | 14.18–14.55× | OK / OK |
| scale/replace-status/10000/encode | patchpack | 11.6 µs | 271 ns | **42.62×** | 41.60–46.66× | OK / OK |
| scale/replace-status/10000/encode | patchpack-untyped | 12.7 µs | 383 ns | **33.10×** | 32.67–33.71× | OK / OK |
| scale/replace-status/10000/decode | patchpack | 18.4 µs | 182 ns | **101.14×** | 97.30–101.85× | OK / OK |
| scale/replace-status/10000/decode | patchpack-untyped | 19.3 µs | 220 ns | **87.50×** | 71.36–91.19× | OK / OK |
| schema/types-classes | patchpack | 83 ns | 125 ns | **0.66×** | 0.66–0.66× | OK / OK |
| schema/types-arrays | patchpack | 42 ns | 42 ns | **1.00×** | 1.00–1.00× | OK / OK |
| schema/build-small | patchpack | 899.9 µs | 101.5 µs | **8.87×** | 8.82–9.35× | OK / OK |
| schema/build-large | patchpack | 49.1 ms | 828.0 µs | **59.34×** | 58.85–60.11× | OK / OK |

Geometric-mean speedup (baseline ÷ current): **14.79×** over 88 cells where current passes parity (14.79× over all 88 timed cells).
`range` = worst to best ratio across rounds (min baseline ÷ max current … max baseline ÷ min current).

Parity failures:

- stream/mixed/encode patchpack [baseline]: patch stream: threw encodePatch #107 replace /users/u000k/status: Cannot add new node - wrong path: /users/u000k/status
- stream/mixed/encode patchpack-untyped [baseline]: patch stream: threw encodePatch #107 replace /users/u000k/status: Cannot add new node - wrong path: /users/u000k/status
- stream/mixed/decode patchpack [baseline]: patch stream: threw encodePatch #107 replace /users/u000k/status: Cannot add new node - wrong path: /users/u000k/status
- stream/mixed/decode patchpack-untyped [baseline]: patch stream: threw encodePatch #107 replace /users/u000k/status: Cannot add new node - wrong path: /users/u000k/status
- stream/mixed+old/encode patchpack [baseline]: patch stream: threw encodePatch #107 replace /users/u000k/status: Cannot add new node - wrong path: /users/u000k/status
- stream/mixed+old/encode patchpack-untyped [baseline]: patch stream: threw encodePatch #107 replace /users/u000k/status: Cannot add new node - wrong path: /users/u000k/status
- stream/mixed+old/decode patchpack [baseline]: patch stream: threw encodePatch #107 replace /users/u000k/status: Cannot add new node - wrong path: /users/u000k/status
- stream/mixed+old/decode patchpack-untyped [baseline]: patch stream: threw encodePatch #107 replace /users/u000k/status: Cannot add new node - wrong path: /users/u000k/status
