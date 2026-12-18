import { expect, test, vi } from "vite-plus/test"
import { createScenario } from "../docs/demo/scenario"
import { historyLimit, parseYaml, startStream } from "../docs/demo/stream"

const codecs = ["PatchPack", "JSON (UTF-8)", "MessagePack", "CBOR"]

test("the playground sends one snapshot, then replays ordered updates on the same replicas", () => {
  const stream = startStream(parseYaml("'a/b~c': [départ, old, remove]\nobsolete: 1"))
  const replicas = stream.rows.map(row => row.receiver?.state)
  const snapshots = stream.rows.map(row => row.snapshot)
  expect(stream.rows.map(row => row.name)).toEqual(codecs)

  const first = parseYaml("'a/b~c': [départ, new]\nadded: 2")
  expect(stream.send(first)).toBe(true)
  expect(stream.patches).toEqual([
    { op: "replace", path: "/a~1b~0c/1", value: "new" },
    { op: "remove", path: "/a~1b~0c/2" },
    { op: "remove", path: "/obsolete" },
    { op: "add", path: "/added", value: 2 },
  ])
  const second = parseYaml("'a/b~c': [départ, new, more]\nadded: [2]")
  const firstTotals = stream.rows.map(row => row.totalBytes)
  expect(stream.send(second)).toBe(true)
  expect(stream.patches).toEqual([
    { op: "add", path: "/a~1b~0c/2", value: "more" },
    { op: "replace", path: "/added", value: [2] },
  ])
  expect(stream.updates).toBe(2)
  stream.rows.forEach((row, i) => {
    expect(row.error).toBeUndefined()
    expect(row.receiver?.state).toBe(replicas[i])
    expect(row.receiver?.state).toEqual(second)
    expect(row.snapshot).toBe(snapshots[i])
    expect(row.updates).toBe(2)
    expect(row.lastDelayMs).toBeGreaterThanOrEqual(0)
    expect(row.totalBytes).toBe(firstTotals[i]! + row.latest!.byteLength)
  })

  expect(stream.send(parseYaml("'a/b~c': [départ, new, more]\nadded: [2] # same values"))).toBe(false)
  expect(stream.updates).toBe(2)
})

test("charts record every update and keep cumulative traffic after old points leave the window", () => {
  const stream = startStream({ value: 0 })
  const initial = stream.history[0]!
  expect(initial.update).toBe(0)
  expect(initial.codecs).toEqual(stream.rows.map(row => ({
    delayMs: null,
    totalBytes: row.snapshot!.byteLength,
  })))

  const count = historyLimit + 5
  for (let value = 1; value <= count; value++) {
    expect(stream.send({ value })).toBe(true)
    const point = stream.history.at(-1)!
    expect(point.update).toBe(value)
    expect(point.codecs).toEqual(stream.rows.map(row => ({
      delayMs: row.lastDelayMs,
      totalBytes: row.totalBytes,
    })))
  }
  expect(stream.history.map(point => point.update)).toEqual(
    Array.from({ length: historyLimit }, (_, index) => count - historyLimit + 1 + index),
  )
  expect(stream.history[0]!.codecs.every((codec, index) => codec.totalBytes > initial.codecs[index]!.totalBytes)).toBe(true)

  const unchanged = stream.history
  expect(stream.send({ value: count })).toBe(false)
  expect(stream.history).toBe(unchanged)
  expect(startStream(stream.document).history.map(point => point.update)).toEqual([0])
})

test("traffic delay queues encoded packets, preserves order, and measures source change to apply", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  try {
    const onDelivery = vi.fn()
    const stream = startStream({ value: 0 }, onDelivery)
    const startedAt = performance.now()
    vi.advanceTimersByTime(5)
    stream.send({ value: [1] }, { delayMs: 100, startedAt })
    vi.advanceTimersByTime(20)
    stream.send({ value: [1, 2] }, { delayMs: 25 })
    stream.send({ value: [1, 2, 3] })
    expect(stream.updates).toBe(3)
    expect(stream.pending).toBe(3)
    expect(stream.rows.map(row => row.receiver?.state)).toEqual(codecs.map(() => ({ value: 0 })))
    expect(stream.history[3]!.codecs.every(codec => codec.delayMs === null && codec.totalBytes > 0)).toBe(true)

    vi.advanceTimersByTime(79)
    expect(onDelivery).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onDelivery).toHaveBeenCalledTimes(codecs.length)
    expect(stream.pending).toBe(0)
    expect(stream.rows.map(row => row.receiver?.state)).toEqual(codecs.map(() => ({ value: [1, 2, 3] })))
    expect(stream.history.slice(1).map(point => point.codecs.map(codec => codec.delayMs))).toEqual([
      codecs.map(() => 105),
      codecs.map(() => 80),
      codecs.map(() => 80),
    ])
    stream.send({ value: 4 }, { delayMs: 25 })
    stream.dispose()
    vi.advanceTimersByTime(100)
    expect(onDelivery).toHaveBeenCalledTimes(codecs.length)
    expect(stream.rows.map(row => row.receiver?.state)).toEqual(codecs.map(() => ({ value: [1, 2, 3] })))
  } finally {
    vi.useRealTimers()
  }
})

test("equal bandwidth limits make packet size and per-link queueing affect delivery", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  try {
    const stream = startStream({ value: 0 })
    stream.send({ value: 1 }, { delayMs: 50, bandwidthKbps: 8 })
    const firstBytes = stream.rows.map(row => row.latest!.byteLength)
    stream.send({ value: 2 }, { delayMs: 50, bandwidthKbps: 8 })
    const secondBytes = stream.rows.map(row => row.latest!.byteLength)
    expect(firstBytes[0]).toBeLessThan(firstBytes[1]!)
    vi.advanceTimersByTime(50 + firstBytes[0]!)
    expect(stream.rows[0]!.receiver!.state).toEqual({ value: 1 })
    expect(stream.rows[1]!.receiver!.state).toEqual({ value: 0 })

    vi.advanceTimersByTime(1000)
    expect(stream.pending).toBe(0)
    expect(stream.rows.map(row => row.receiver?.state)).toEqual(codecs.map(() => ({ value: 2 })))
    expect(stream.history[1]!.codecs.map(codec => codec.delayMs)).toEqual(firstBytes.map(bytes => 50 + bytes))
    expect(stream.history[2]!.codecs.map(codec => codec.delayMs)).toEqual(secondBytes.map((bytes, index) => 50 + firstBytes[index]! + bytes))
  } finally {
    vi.useRealTimers()
  }
})

test("playback generates one operation per change without overwriting user data", () => {
  const original = parseYaml("room: gate\nlive: player-owned")
  const stream = startStream(original)
  const advance = createScenario()
  const operationKinds = new Set<string>()
  for (let i = 0; i < 30; i++) {
    expect(stream.send(advance(stream.document))).toBe(true)
    expect(stream.patches).toHaveLength(1)
    operationKinds.add(stream.patches[0]!.op)
  }
  expect(operationKinds).toEqual(new Set(["add", "replace", "remove"]))
  expect(stream.document).toMatchObject({ room: "gate", live: "player-owned" })
  for (const row of stream.rows) expect(row.receiver?.state).toEqual(stream.document)

  const arrayStream = startStream(parseYaml("[1, 2]"))
  const advanceArray = createScenario()
  expect(arrayStream.send(advanceArray(arrayStream.document))).toBe(true)
  expect(arrayStream.patches[0]).toMatchObject({ op: "add", path: "/2" })
  expect(arrayStream.send(advanceArray(arrayStream.document))).toBe(true)
  expect(arrayStream.patches[0]).toMatchObject({ op: "replace", path: "/2/player/x" })
  for (const row of arrayStream.rows) expect(row.receiver?.state).toEqual(arrayStream.document)
})

test("invalid YAML and root changes leave the existing stream ready for a valid edit", () => {
  const stream = startStream(parseYaml("{}"))
  expect(() => parseYaml("broken: [")).toThrow(/Source YAML/)
  expect(() => parseYaml("duplicated: 1\nduplicated: 2")).toThrow(/duplicate|unique/i)
  expect(() => stream.send(parseYaml("[]"))).toThrow(/Restart stream/)
  expect(() => parseYaml("number: 9007199254740993")).toThrow(/safe range/)
  expect(() => parseYaml("a: &a [*a]")).toThrow(/alias/i)
  expect(stream.updates).toBe(0)
  expect(stream.send(parseYaml("ready: true"))).toBe(true)
  expect(stream.rows.map(row => row.receiver?.state)).toEqual(codecs.map(() => ({ ready: true })))
})
