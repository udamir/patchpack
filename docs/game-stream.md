---
aside: false
---

<script setup>
import Playground from './demo/Playground.vue'
</script>

# Game stream demo

Sync an 8,192 × 8,192-unit game world split into 64 zones, starting with 4,096 objects. Each update moves 48 players and NPCs across eight active zones. Combat changes health and spawns or removes projectiles. Pickups despawn and return as zones become active again.

Press **Play** to watch the server world and the generated JSON Patch. Compare PatchPack’s encoded payload with another codec directly below. All five codecs receive the same complete world and ordered changes. Choose a bandwidth to see its effect on live traffic and change-to-apply delay. For arbitrary state, use the [YAML playground](./playground.md).

<ClientOnly>
  <Playground game />
</ClientOnly>

## How the comparison works

**Compare bandwidths** records one deterministic run of 120 updates at 20 changes per second, then replays its measured codec work and exact packet sizes through four independent link simulations. The table shows p95 update delay, average update bytes, snapshot bytes, and total traffic. Snapshot delivery is immediate and its bytes are counted in traffic. The simulation includes the time to prepare a change, encode it, transmit it, wait for the configured one-way delay, and decode and apply it. Queueing starts when updates arrive faster than a link or client can process them. The modeled results vary with browser timing.

PatchPack uses its snapshot session and bound decoder. JSON, MessagePack, and CBOR encode the same JSON Patch list. Colyseus receives the same changes through typed map and entity setters and sends its native deltas. The adapter's setter work is included in its encode time. Every packet is applied to a persistent client and checked against the authoritative state. The demo represents one client receiving the whole world. It uses no interest management, transport headers, compression, or packet loss. [Colyseus Schema](https://docs.colyseus.io/state/schema)

## Example run

Headless Chrome, 120 updates at 20 per second and 40 ms simulated one-way latency. Colyseus Schema version 5.0.52. Traffic includes the snapshot. Delay columns show modeled p95 in milliseconds.

| Codec | Snapshot | Avg. per update | Total traffic | Unlimited | 256 kb/s | 2,000 kb/s | 10,000 kb/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| PatchPack | 56.9 KiB | 540.8 B | 120.3 KiB | 40.30 | 57.79 | 42.49 | 40.74 |
| Colyseus Schema | 91.9 KiB | 568.7 B | 158.6 KiB | 40.40 | 58.77 | 42.69 | 40.84 |
| JSON (UTF-8) | 175.6 KiB | 6.5 KiB | 953.0 KiB | 40.30 | 18,010.66 | 68.30 | 45.89 |
| MessagePack | 100.0 KiB | 5.1 KiB | 716.7 KiB | 40.40 | 13,127.27 | 62.52 | 44.73 |
| CBOR | 104.1 KiB | 5.2 KiB | 727.7 KiB | 40.40 | 13,330.24 | 62.98 | 44.84 |

At 256 kb/s, the JSON Patch streams serialized by JSON, MessagePack, and CBOR build a backlog. PatchPack and Colyseus Schema stay close in update delay. PatchPack uses about 24% fewer total bytes than Colyseus Schema in this run, with most of that saving on the initial snapshot.
