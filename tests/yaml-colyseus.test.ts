import { expect, test } from "vite-plus/test"
import { createScenario } from "../docs/demo/scenario"
import { parseYaml, startStream } from "../docs/demo/stream"
import { createYamlTransport } from "../docs/demo/yaml-colyseus"

const codecs = ["PatchPack", "Colyseus Schema", "JSON (UTF-8)", "MessagePack", "CBOR"]

test("Colyseus native YAML deltas handle arbitrary keys, scalars and container changes", () => {
  const stream = startStream(parseYaml("'': null\n'map/~': {key: first}\nlist: [old, 4, true]"), undefined, [createYamlTransport()])
  expect(stream.rows.map(row => row.name)).toEqual(codecs)
  const colyseus = stream.rows[1]!
  expect(colyseus.receiver?.state).toEqual(stream.document)
  const snapshot = colyseus.snapshot

  for (const yaml of [
    "'': 9007199254740991\n'map/~': {key: next, added: false}\nlist: [{new: null}, 6, false, café]",
    "'': -9007199254740991\n'map/~': {key: [one, two]}\nlist: [null, 8]",
    "'': 0.125\n'map/~': {}\nlist: []",
    "'': null\n'map/~': {key: updated}\nlist: [[true], {second: 2}]",
  ]) {
    const next = parseYaml(yaml)
    expect(stream.send(next)).toBe(true)
    expect(colyseus.receiver?.state).toEqual(next)
    expect(colyseus.error).toBeUndefined()
    expect(colyseus.latest!.byteLength).toBeGreaterThan(0)
    expect(colyseus.snapshot).toBe(snapshot)
  }
  expect(colyseus.updates).toBe(4)
})

test("Colyseus participates in playback from a YAML sequence", () => {
  const stream = startStream(parseYaml("[0, [a], {}]"), undefined, [createYamlTransport()])
  const next = createScenario()
  for (let i = 0; i < 13; i++) expect(stream.send(next(stream.document))).toBe(true)
  for (const row of stream.rows) {
    expect(row.error, row.name).toBeUndefined()
    expect(row.updates).toBe(13)
    expect(row.receiver?.state).toEqual(stream.document)
  }
})
