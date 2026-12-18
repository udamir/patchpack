---
layout: home

hero:
  name: PatchPack
  text: Binary snapshots and patches
  tagline: Synchronize a document with a snapshot and an ordered stream of compact updates.
  actions:
    - theme: brand
      text: Open YAML playground
      link: /playground
    - theme: alt
      text: Open game stream demo
      link: /game-stream
    - theme: alt
      text: Read the wire format
      link: /spec

features:
  - title: Compact patch streams
    details: Use compact node and slot IDs, reuse map keys within a session, and batch multiple updates in one ordered message.
  - title: Flexible state shapes
    details: Use plain objects and arrays, or declare stable types to omit field names and prepare handles for frequent scalar updates.
  - title: Direct client replay
    details: Apply patches in place or read them as JSON Patch operations. Send a current snapshot when a client joins midstream.
---
