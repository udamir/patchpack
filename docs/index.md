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
  - title: Stateful patch encoding
    details: Encode subsequent updates against the shared document instead of sending full paths on every change.
  - title: Direct client replay
    details: Decode each frame into JSON Patch operations or apply it directly to a bound replica.
  - title: Standalone values
    details: Encode single values for messages that travel independently of a patch session.
---
