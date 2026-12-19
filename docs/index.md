---
layout: home

hero:
  name: PatchPack
  text: Binary state sync
  tagline: Send one snapshot, then stream the changes. Keep a client replica up to date over any ordered transport.
  actions:
    - theme: brand
      text: Get started
      link: /guide
    - theme: alt
      text: Run the game demo
      link: /game-stream
    - theme: alt
      text: Try the YAML playground
      link: /playground

features:
  - title: Start with JSON Patch
    details: Use plain objects and arrays. Send add, replace and remove operations together in one ordered message.
    link: /guide
    linkText: Send your first update
  - title: Update objects by location
    details: Resolve a player once, then write coordinates by field index. Mix those writes with spawns and removals in the same batch.
    link: /api#direct-object-locations
    linkText: Explore the 1.1 API
  - title: Replay on the client
    details: Apply updates in place or decode them into operations. Bring a late joiner up to date with a fresh snapshot.
    link: /guide#joining-and-reconnecting
    linkText: Manage a stream
  - title: Choose a client
    details: Compare JavaScript, C#, C++, Java, Dart and Swift implementations and check which targets have been tested.
    link: /clients
    linkText: Check client support
  - title: Compare performance
    details: See encoding and decoding times for 97 changes per frame, then explore how bandwidth affects a game with 4,096 objects.
    link: /benchmarks
    linkText: Read the measurements
  - title: Implement the protocol
    details: Follow a snapshot and its updates on the wire. Learn how node IDs, field slots and shared map keys work.
    link: /spec
    linkText: Read the wire format
---
