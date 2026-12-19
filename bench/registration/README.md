# Initial schema registration in PatchPack

These are historical prepared-API results. The production Mosx journal now uses direct locations. To keep this comparison focused on prepared handles, its worker translates the game fixture's location calls back into cached prepared operations and restores the original byte-only shortcut in temporary builds.

## What the prepared API already does

There are three different registration costs.

1. **Definitions**, once per encoder. `new PatchEncoder({ types })` copies and validates ordered property names, creates type descriptors, and builds shape lookup and generated-code caches as objects arrive. The decoder can read the declarations from the snapshot or use predeclared types. Both constructors already have an internal registry parameter.
2. **Live addresses**, once per snapshot and incrementally thereafter. `reset` traverses the actual projection, classifies each container and assigns node IDs. The decoder reconstructs the corresponding table. Dynamic keys, array positions, free IDs and epochs belong to this particular stream. Different visibility sets can give the same actor different addresses.
3. **Prepared handles**, on demand. Mosx resolves one object path per active membership and obtains field handles as changes arrive. Each prepared replacement looks up a handle in a WeakMap, verifies live identity and scalar status, writes the operation header and encodes the value. The usual decoder builds ordered JSON Patch objects. Bound replay follows a separate path.

The distinction matters for optimization. Sharing declarations can reduce startup. Changing how live fields are addressed can reduce steady-state CPU. Sending declarations out of band changes the snapshot size. These are independent decisions.

See [encoder](../../src/encoder.ts), [type registry](../../src/schema/registry.ts), [node table](../../src/schema/nodes.ts), [snapshot reader](../../src/snapshot/reader.ts) and [decoder](../../src/decoder.ts).

## Experiments

Every variant starts with the same working-tree sources and uses identical ES2020 CommonJS bundle settings. [build.mjs](build.mjs) edits isolated temporary copies. No variant is shipped.

| Variant | Change | Question |
|---|---|---|
| base / repeat | Two independently built copies of the current implementation | How much does an unchanged result vary? |
| shared | Reuse the encoder type registry for channels receiving the same definitions object | Does paying for schema construction once per journal help? |
| slots | Lazily cache a frozen field handle per live node and slot. Check exact object identity against the current row on every write | Can we avoid per-write WeakMap lookup and duplicate handle allocation? |
| eager | Same lookup as slots, with all typed slots allocated on node creation, including dynamic joins | Is preparing every address up front worth its cost? |
| numeric | Use the short-address writer for all numbers and extend the ordinary scalar decoder loop to signed integers, wider integers and floats | How much does the existing byte specialization miss? |
| combined | Lazy slots plus numeric, without shared definitions | How do these two changes interact? |

The numeric experiment uses the existing adaptive number writer. It preserves fractional values and does not impose a declared numeric width. It also replaces the inline byte writer with the general number writer, so byte-heavy streams can lose speed. No changes were made to packing, change selection, old values, listener ownership or delivery.

## Method

The standalone workers run the built Mosx TickJournal adapter with seed 1937, 30 initial ticks and 120 measurement ticks. Each variant runs in six fresh Node processes per game, rotating and reversing launch order. Each process runs three warm-up passes and eight measured passes. Results are medians across process medians. Creation and reset figures sum all streams in the scenario at startup. They measure warm process initialization of fresh sessions. Registration and codec times are sums of the individual calls divided by 120 ticks.

The worker records the exact canonical stream sequence first. The first process for each variant and game checks every snapshot, packet and decoded patch list against the independent baseline, including warm-up ticks. All timed repetitions check stream, frame and operation counts. Decoding uses the same baseline packets for all variants. The same public frame is counted once even when many clients consume it.

Timing covers constructor, reset, object/field registration, encodePrepared and ordinary decode separately. It excludes state application, simulation, view filtering, journal work outside the codec, transport, private/public envelope packing and listener copies. Timing tiny registration calls includes clock and instrumentation overhead. Values are codec costs per simulation tick across unique streams, not total game tick latency or per-client replay costs. Do not compare them directly with Colyseus state application.

## Findings

[Full process ranges, operation counts, traffic and memory](results.md). Apple M5 Pro, arm64, Node 26.13.1. Lower times are better.

| Game | Prepared share of operations | Base encode → combined µs | Base decode → combined µs | Interpretation |
|---|---:|---:|---:|---|
| RPG | 43.1% | 158.57 → 156.03 | 80.30 → 81.63 | No convincing change. Try registered parent containers next. |
| FPS | 89.6% | 223.56 → 167.10 | 143.64 → 118.72 | 25% less encode time and 17% less decode time |
| Arcade | 98.7% | 15.43 → 12.29 | 14.43 → 15.48 | Lazy slots alone gave the best encode time, 11.15 µs. No clear decoder gain. |
| Racing | 99.5% | 22.08 → 13.57 | 25.67 → 17.64 | 39% less encode time and 31% less decode time |

The two identical builds differed by up to 5.8% in encode time and 8.3% in decode time. Small deltas, particularly RPG and arcade decode, do not justify speedup claims. Even combined FPS and racing improvements refer to codec calls alone. Mosx uses bound replay in its production client, so the ordinary decoder improvements only benefit consumers of patch lists. All tested packet bytes were unchanged.

### Where CPU time went

Separate V8 profiles sampled the baseline every 80 µs over 24 extra passes. The shares below are self samples inside the named codec stack. Inlining can move costs between functions. GC is the share across the entire worker including the harness.

| Game | Encoder observations | Decoder observations | GC |
|---|---|---|---:|
| RPG | Map slot lookup 14.3%, path traversal 11.3%, typed property lookup 5.9% | Operation handling, heap maintenance, key escaping and strings all contribute | 5.7% |
| FPS | Prepared replacement 27.1%, map slot lookup 8.5% | Generic operation parser 18.3%, integer loop 10.1%, value reader 8.9% | 5.7% |
| Arcade | Prepared replacement 64.6% | Existing integer loop 50.9% | 4.0% |
| Racing | Prepared replacement 42.8%, patch header 16.6%, number selection 8.5% | Generic operation parser 20.3%, integer loop 14.2% | 3.8% |

The prepared replacement function includes identity validation, type checks, header writing and some numeric work. The sample share is not an estimate of WeakMap cost alone. The isolated slots experiment reduced encoding time by 23–28% in FPS, arcade and racing. The wider numeric experiment mattered most on racing and FPS, where float positions are common. Arcade already has a good inline byte writer. Preserve that shortcut before dispatching other numbers in a production version.

RPG issued 19,528 field preparations against only 46,268 prepared writes across the measured ticks. Racing issued 144 against 105,654. A policy of preparing everything before a view sees its first update pays the highest price when membership turns over frequently. In RPG eager creation increased reset time by 43% and encoding by 23% because new subtrees incur the same allocations as initial state.

### Startup, memory and traffic

Sharing encoder declarations reduced construction time across all four scenarios by 23–32%. The absolute saving was 55–81 µs for all channels together at startup. The benefit recurs when opening new views. The shared experiment also reuses shape and generated-code caches, which can affect reset times. It does not amortize traversal of distinct projected states. There is no consistent steady-state improvement from declaration sharing alone.

The [memory control](footprint.mjs) measures six simultaneous encoder sessions over the same 4,096-actor input with 12 declared fields per actor. It retains object and field handles, runs explicit GC and measures the change in heap usage plus ArrayBuffer storage divided by session count. Values are approximate medians of three processes, excluding the existing input state. They are neither RSS nor allocation rates. Eager preparation used 3,719 KiB per session immediately after reset versus 1,030 KiB for the baseline. Even after all actors obtained two handles, lazy slots used 2,779 KiB versus 4,375 KiB eager. Canonical slots retain their handles until node removal or reset. WeakMap handles can be collected sooner when a caller drops references, which this test intentionally does not do.

Use the current predeclaration API when both endpoints already know the same ordered type and string declarations.

```ts
const types = { World: ["units"], Actor: ["x", "y", "hp"] }
const enc = new PatchEncoder({ types })
const dec = new PatchDecoder({ types })
const snapshot = enc.reset(world, { types: false })
dec.decodeState(snapshot)
```

With a World and 12-field Actor declaration, this saved 54 bytes at every tested size. That was 27% at 8 actors and 0.04% at 4,096. Incremental packets were byte-identical. An incompatible decoder rejected the snapshot. Include declaration distribution in the network budget if the client must fetch definitions. Keep self-describing snapshots for unknown peers or after schema evolution.

## Proposed production design

### 1. Share immutable declarations across sessions

Proposed API only. Retain the existing constructors and prepared methods.

```ts
const schema = compileSchema({ types, strings })
const encoder = schema.createEncoder({ sessionCheck: true })
const decoder = schema.createDecoder()
const initial = encoder.reset(view)
decoder.decodeState(initial)
```

Copy and validate declarations once. Resolve class properties once per explicit compilation. Preserve declaration order, escaped names, extension rules and the existing option to disable code generation. Share immutable descriptors, serialized declarations and precomputed fingerprint inputs. Keep shape cache budgets bounded. The shared PoC keys a WeakMap by the input object and assumes immutable definitions from Mosx. It would silently reuse outdated metadata after in-place edits to a public options object. An explicit compiled schema gives this lifetime a clear boundary.

The current type descriptors contain mutable counters and decoder safety state such as `plainAt`. Keep decoder-specific checks, peer-provided definitions, node IDs, paths, key tables, heaps, epochs, writers, poison flags and references isolated. A shared type plan never authorizes sharing encoded output between different views.

### 2. Create field capabilities only when used

On first request resolve the live typed parent and declared slot. Create one immutable handle in a session-local sparse row. During a write verify the canonical handle by exact identity, check that the target remains a present scalar and use the registered position. When the actor is removed clear the row before reusing the numeric node ID. Array shifts preserve the object identity. A replacement at the same pointer creates a new identity. Continue accepting mixed structural and scalar patches in order.

The PoC uses ordinary arrays and exposes numeric properties on frozen handles. Production must keep the opaque contract, avoid calling untrusted getters, prevent inherited slots from participating, and verify cross-session, stale, forged and detached handles. A direct property read on an arbitrary caller object differs from a WeakMap lookup. Test a hardened implementation under the same benchmark before enabling it. For very wide sparse types use bounded or paged storage. Do not cache every slot unconditionally.

### 3. Keep the existing wire and make numeric dispatch wider

Keep inline bytes for eligible short addresses. For signed, larger and fractional numbers, reuse the canonical numeric writer after a short header. On ordinary decode accept the corresponding numeric tags in the scalar loop with full bounds checks. Fall back at the original operation tag for containers, old values, unknown slots and structural edits. Do not round coordinates, fill unchanged fields or reorder operations to manufacture pairs. Existing byte-pair registration remains useful for naturally homogeneous streams.

### 4. Address RPG separately with prepared containers

The next unmeasured experiment should register the live parent of a dynamic collection once per view. For example, prepare `/world` and `/inventories/p7/items`, then address a child by its raw key in the same ordered batch as existing scalar writes. Avoid building an escaped pointer only to parse it again. Keep key registration, removal, map compaction, old values and object creation in the existing codec. Cache the parent identity, never an unchecked mutable map position. Invalidate the handle on parent replacement, reset or view closure. Test movement, structural changes and reentry under fog of war. This specifically targets the RPG profile, where optimizing only scalar dispatch had little effect.

### Rollout gates

- Keep application code unchanged for the lazy-slot experiment. Add explicit schema factories only after the descriptors and mutable session state are cleanly separated.
- Check every prototype against the baseline. [check.mjs](check.mjs) covers foreign, copied and stale handles, array shifts, ID reuse, escaped names, reset, numeric boundaries, special values, mixed operations and truncated packets. Production still requires the complete test suite, conformance fixtures, fuzzing, malicious getters, listener isolation and late joins.
- Compare a hardened lazy-slot writer retaining inline bytes against the original and the combined PoC. Track registration and full reset costs separately. Repeat on supported Node versions. Require repeatable wins over same-build noise and no material regression for sparse views before release.

## Reproduce

Use the sibling Mosx checkout with its production tick adapter and its dependencies installed. Build Mosx first. Run these commands from the PatchPack root with its development dependencies installed.

```sh
npm --prefix ../mosx run build
node bench/registration/check.mjs
node bench/registration/run.mjs
node bench/registration/footprint.mjs
node bench/registration/profile.mjs
node bench/registration/report.mjs
```

The timing and memory commands save raw JSON under ignored `bench/results/`. The report command renders Markdown to stdout. The run command accepts game names and supports `ROUNDS` and `REPEATS` for smoke runs. The runner temporarily redirects the codec constructor inside each isolated worker while loading Mosx. Neither repository's source is overwritten. Profiles run separately from headline timings.
