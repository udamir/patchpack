# PatchPack conformance fixtures

[fixtures.json](fixtures.json) can be consumed without Node.js. The version at its top identifies the fixture layout. The packet format is described in the [wire spec](../docs/spec.md).

- `values` covers standalone values, expected wire hex, and decoded output.
- `sessions` contains an initial document, encoder options, a snapshot, and ordered frames. Each frame carries input patches, expected decoded operations and state, and optional late-join snapshot bytes.
- The epoch vector exercises wrong-session rejection and recovery. The invalid values must fail with a malformed-message error.

A value with a `$wire` marker represents a value outside plain JSON. The corpus uses `undefined`, `bytes` with a hex string, `date` with Unix milliseconds or null for an invalid date, and `number` with a spelling for NaN and infinities. Marker objects belong to the fixture representation.

Regenerate with the TypeScript reference. Review fixture changes against the spec before committing them. The generator verifies each replay against the reference state, and two golden messages have independent byte assertions.

```sh
pnpm build
node conformance/generate.mjs
node conformance/generate.mjs --check
```
