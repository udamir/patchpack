# Incremental byte-pair registration PoC

Use the experimental registry for streams with frequent arrivals, departures or unrelated structural edits. For stable populations, the fixed layout is simpler and faster to initialize. Both use the same PatchPack messages.

## Using the PoC

```ts
import { PatchEncoder, PatchDecoder } from "patchpack"

const server = new PatchEncoder({ types: { Player: ["x", "y"] } })
const client = new PatchDecoder()
client.decodeState(server.reset({ players: { alice: { x: 1, y: 2 } } }))
const options = { fields: ["x", "y"] } as const
const tx = server.createBytePairs(options)
const rx = client.createBytePairs(options)
tx.register(0, "/players/alice")
rx.register(0, "/players/alice")

// Deliver structural messages before any movement using the new object.
const spawn = server.encode({ op: "add", path: "/players/bob", value: { x: 3, y: 4 } })
client.decode(spawn)
tx.register(1, "/players/bob")
rx.register(7, "/players/bob") // local indices can differ

const moves = Uint32Array.of(1 | (10 << 16) | (20 << 24))
const scratch = new Uint8Array(tx.maxBytes(moves.length))
const length = tx.encodeInto(moves, scratch)
const output = new Uint32Array(1)
rx.decodeInto(scratch.subarray(0, length), output)
console.log(output[0]! & 65535) // 7

client.decode(server.encode({ op: "remove", path: "/players/bob" }))
// Bob's indices have expired on both sides. Alice is still registered.
tx.unregister(0) // optional explicit removal while the object still exists
rx.unregister(0)
tx.dispose()
rx.dispose()
```

The example decodes changes without applying them. A receiver using ordinary JSON Patch or bound replay needs no registry. A packed receiver must register objects before decoding their movement. The application chooses the local indices and coordinates the order of structural and movement messages.

## Invalidation rules

- The registry starts empty. The first object establishes both field positions for its lifetime. Each index (0–65,535) and live object can be registered once per layout. Unregister a live entry before remapping it. The [byte pair restrictions](../docs/api.md#prepared-byte-pairs) still apply.
- The forward table maps local indices to node IDs. The reverse table maps IDs to local indices. Registration walks one path. Lookup and deletion are constant time. Table growth occasionally copies the existing entries. Memory scales with the highest indices reached on each side.
- Each layout subscribes once to structural changes. Removing a node clears both directions before the ID can be reused. Removing a watched field or changing it into a container drops that entry. Restoring it requires explicit registration. A same-shape replacement also needs a fresh registration. An array shift keeps the original object registered at the original local index.
- Unrelated field changes leave the registration intact. Invalidation work scales with the number of active layouts and removed nodes, independent of the total registered population. Call `dispose()` when dropping a registry, since the session keeps a reference to it.
- Replacing the shared prefix object, losing its scalar slot, or resetting the session invalidates the entire layout. Recreate it before sending further pairs. After reusing an ID or application index, ordered delivery is essential. The wire carries no per-object generation to detect late messages.
- The PoC does not extend declared schemas in place. Send an ordinary object replacement for a new shape and register it only if its fields are compatible. Root replacement requires a fresh snapshot.

## Measurements

Apple M5 Pro, Node 26.13.1 on arm64. Times are nanoseconds. Setup is **separate** from timed encode and decode. It includes both endpoints' registration or rebuild calls. A zero means no external call was needed. Internal invalidation runs inside the codec. **No application of patches is timed.**

At 4,096 units, combined setup for one spawn fell from 692,063 ns to 376 ns. For 128 units it fell from 21,823 ns to 250 ns. A despawn needed no external setup. After edits, median encode/decode for 48 moves at the larger size changed from 247/264 ns to 250/263 ns. The difference is within run variation. Full setup after a snapshot cost about 17% more with incremental registration.

In separate CPU profiles, lookup and path resolution (`slotOf`, `resolve`, `resolvePath`) accounted for 84.5% of fixed-layout samples and 44.5% of incremental samples. Repeated prefix replacement and resets still require full registration. If these are frequent, the next experiment should let callers rebind the shared prefix independently.

### 4096 units

| Change | Fixed encode | Decode | Setup | Local encode | Decode | Setup | Bytes |
|---|---:|---:|---:|---:|---:|---:|---:|
| steady pairs | 244 | 258 | 0 | 246 | 260 | 0 | 383 |
| scalar and old value | 750 | 677 | 0 | 625 | 531 | 0 | 4 |
| pairs after edits | 247 | 264 | 0 | 250 | 263 | 0 | 384 |
| scalar type changes | 917 | 719 | 0 | 792 | 604 | 0 | 13 |
| typed spawn | 875 | 459 | 692063 | 792 | 448 | 376 | 12 |
| undeclared object | 2438 | 1458 | 691656 | 1573 | 1073 | 0 | 34 |
| map field add | 1104 | 781 | 0 | 666 | 552 | 0 | 9 |
| map field remove | 521 | 208 | 0 | 458 | 177 | 0 | 3 |
| array append | 844 | 500 | 691135 | 667 | 458 | 0 | 7 |
| nested subtree removal | 750 | 417 | 688823 | 573 | 355 | 0 | 3 |
| unrelated typed field removed | 563 | 542 | 690052 | 375 | 355 | 0 | 3 |
| typed field restored | 458 | 208 | 0 | 271 | 125 | 0 | 4 |
| array insert before target | 854 | 605 | 691479 | 520 | 480 | 0 | 7 |
| array remove before target | 708 | 354 | 691354 | 417 | 250 | 0 | 3 |
| array element replaced | 490 | 313 | 689948 | 333 | 250 | 292 | 7 |
| ancestor replacement | 792 | 573 | 689958 | 500 | 438 | 250 | 7 |
| map compaction | 8813 | 3406 | 0 | 7542 | 3187 | 0 | 134.5 |
| same shape replacement | 427 | 292 | 692948 | 375 | 271 | 322 | 8 |
| watched field removed | 531 | 531 | 690938 | 323 | 375 | 0 | 3 |
| watched field restored | 458 | 177 | 689386 | 240 | 125 | 250 | 4 |
| scalar to container | 1333 | 917 | 689271 | 730 | 563 | 0 | 13 |
| container to scalar | 542 | 292 | 687979 | 355 | 209 | 291 | 4 |
| complete shape change | 1521 | 1240 | 690667 | 917 | 802 | 0 | 29 |
| dynamic to typed | 583 | 375 | 689906 | 355 | 291 | 250 | 8 |
| remove and reuse ID | 1094 | 708 | 689156 | 594 | 458 | 250 | 15 |
| despawn | 375 | 250 | 688594 | 250 | 208 | 0 | 4 |
| prefix parent replacement | 844 | 594 | 687229 | 500 | 375 | 829448 | 4 |
| root reset | 913802 | 457573 | 806145 | 889469 | 462521 | 941958 | 39923 |

### 128 units

| Change | Fixed encode | Decode | Setup | Local encode | Decode | Setup | Bytes |
|---|---:|---:|---:|---:|---:|---:|---:|
| steady pairs | 231 | 255 | 0 | 235 | 259 | 0 | 342 |
| scalar and old value | 333 | 240 | 0 | 334 | 250 | 0 | 4 |
| pairs after edits | 236 | 258 | 0 | 237 | 262 | 0 | 344 |
| scalar type changes | 605 | 375 | 0 | 605 | 375 | 0 | 13 |
| typed spawn | 625 | 334 | 21823 | 646 | 365 | 250 | 12 |
| undeclared object | 1209 | 834 | 21750 | 1146 | 833 | 0 | 34 |
| map field add | 583 | 375 | 0 | 521 | 333 | 0 | 9 |
| map field remove | 375 | 166 | 0 | 375 | 125 | 0 | 3 |
| array append | 583 | 291 | 21750 | 542 | 292 | 0 | 7 |
| nested subtree removal | 500 | 333 | 21563 | 500 | 333 | 0 | 3 |
| unrelated typed field removed | 292 | 209 | 21584 | 292 | 208 | 0 | 3 |
| typed field restored | 250 | 105 | 0 | 208 | 83 | 0 | 4 |
| array insert before target | 459 | 333 | 21667 | 417 | 292 | 0 | 7 |
| array remove before target | 334 | 208 | 21604 | 292 | 208 | 0 | 3 |
| array element replaced | 292 | 208 | 21542 | 292 | 208 | 250 | 7 |
| ancestor replacement | 396 | 313 | 21552 | 417 | 334 | 167 | 7 |
| map compaction | 8364 | 3563 | 0 | 8230 | 3584 | 0 | 134.5 |
| same shape replacement | 333 | 209 | 21802 | 334 | 250 | 250 | 7 |
| watched field removed | 292 | 209 | 21406 | 250 | 209 | 0 | 3 |
| watched field restored | 250 | 105 | 21501 | 208 | 83 | 250 | 4 |
| scalar to container | 708 | 459 | 21521 | 615 | 458 | 0 | 13 |
| container to scalar | 334 | 188 | 21542 | 292 | 188 | 250 | 4 |
| complete shape change | 855 | 709 | 21490 | 833 | 708 | 0 | 28 |
| dynamic to typed | 416 | 271 | 21604 | 375 | 292 | 250 | 7 |
| remove and reuse ID | 667 | 438 | 21646 | 625 | 438 | 168 | 14 |
| despawn | 250 | 167 | 21334 | 250 | 167 | 0 | 3 |
| prefix parent replacement | 375 | 250 | 21417 | 417 | 250 | 31052 | 4 |
| root reset | 33594 | 21021 | 24969 | 33490 | 22000 | 33312 | 1114 |

## Reproduce

Run `npm --prefix bench run bench:incremental` after installing the [benchmark dependencies](README.md#setup). The runner builds the package and uses its ESM entry for both strategies. It writes process medians to `bench/results/incremental.json` in the order encode, decode, sender setup, receiver setup and bytes.

Each world has the stated population plus a registered squad member and a temporary guest. Each process runs 20 warm-up cycles followed by 200 measured cycles for 128 units or 40 for 4,096. A cycle includes 25 edits or batches, with a snapshot reset every fourth cycle. The first warm-up checks ordinary encoding and decoding against each structural and packed frame. Tests separately check ordered bound replay and stale entries.

The fixed strategy rebuilds once per invalidating edit batch or membership change, using precomputed paths. It skips rebuilds when the layout remains valid. The local strategy registers changed targets explicitly. Both exclude updating the application's path list. Each structural call is timed once per cycle, so small differences include timer noise. Each movement frame contains 48 pairs and a counter, averaged over 256 repeated calls at steady state or 16 after each edit. Bytes are medians, including the snapshot for root reset. No transport or input generation is timed.

The tables report medians across six fresh processes per strategy, alternating launch order. Setup sums the two endpoint medians per process. At 4,096 units, the fixed spawn setup ranged from 690,062 to 708,813 ns across runs, versus 375–397 ns for incremental. Steady encode ranged from 243–247 ns fixed and 245–250 ns local. Steady decode ranged from 256–262 ns fixed and 259–264 ns local. Do not extrapolate the setup speedup to full ticks or sessions with many concurrent layouts.
