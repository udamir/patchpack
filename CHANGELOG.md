# Changelog

## 1.1.0

- `PatchEncoder.location(path)` resolves an object or array by JSON Pointer for repeated batch updates.
- `PatchEncoder.bindState()` registers per-session object locations. `beginBatch()` mixes indexed field writes, container edits and ordinary patches in wire order.
- `prepareBytePairs()` encodes and decodes pairs of unsigned byte fields using caller-owned buffers. Experimental `createBytePairs()` supports incremental registration and removal.
- Existing 1.0 streams remain compatible. Locations and pair registrations are local to a session.

## 1.0.0

### Highlights

- `PatchEncoder` and `PatchDecoder` manage snapshots and incremental JSON Patch sessions. A single message can carry multiple operations.
- `bindState()` and `applyBound()` replay patches directly into a client replica. `applyDecodedPatches()` applies decoded JSON Patch objects in place.
- Prepared field and object handles reuse resolved addresses for frequent scalar updates.
- Smaller, faster snapshots and patches, with typed errors and explicit recovery after a failed encode or decode. [Benchmarks](https://github.com/udamir/patchpack/blob/master/bench/RESULTS.md)
- ESM, CommonJS, and a standalone browser bundle with no runtime dependencies.

### Upgrading from 0.4

- Upgrade servers and clients together and start each session with a fresh 1.0 snapshot. The wire format changed.
- Migrate to `PatchEncoder` and `PatchDecoder`. The deprecated `PatchPack` wrapper can start a new session when the state changes outside the existing session. Every client then needs the new snapshot. The `schema` property and legacy schema exports were removed.
- Binary results use `Uint8Array`. Decode methods return `unknown` by default, and `JsonPatch` is discriminated by `op`.
- Use `add` for absent values and `replace` or `remove` for existing values. Patch paths follow JSON Pointer rules.
- Import the package from `patchpack`. The standalone browser script exposes the `patchpack` global.
- Use Node.js 22 or newer, or an ES2020 browser or bundler. TypeScript consumers need 5.7 or newer.

[API reference](https://github.com/udamir/patchpack/blob/master/docs/api.md) · [Examples](https://github.com/udamir/patchpack/blob/master/docs/guide.md) · [Wire format](https://github.com/udamir/patchpack/blob/master/docs/spec.md)
