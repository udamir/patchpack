import { expect, test } from "vite-plus/test"
import { advanceGame, createGame } from "../docs/demo/game"
import { createGameTransport } from "../docs/demo/game-colyseus"
import { replayAtBandwidth } from "../docs/demo/game-comparison"
import { startStream } from "../docs/demo/stream"

test("all five codecs replay a large game world with movement, combat and entity churn", () => {
  let world = createGame()
  expect(Object.keys(world.zones)).toHaveLength(64)
  expect(Object.values(world.zones).reduce((count, zone) => count + Object.keys(zone.objects).length, 0)).toBe(4096)
  const stream = startStream(world, undefined, [createGameTransport()])
  for (const row of stream.rows) expect(row.receiver?.state).toEqual(world)
  const snapshots = stream.rows.map(row => row.snapshot)

  let added = 0
  let removed = 0
  for (let i = 0; i < 24; i++) {
    world = advanceGame(world)
    expect(stream.send(world)).toBe(true)
    added += stream.patches.filter(patch => patch.op === "add").length
    removed += stream.patches.filter(patch => patch.op === "remove").length
  }
  expect(added).toBeGreaterThan(24)
  expect(removed).toBeGreaterThan(24)
  expect(stream.rows).toHaveLength(5)
  for (const [index, row] of stream.rows.entries()) {
    expect(row.error, row.name).toBeUndefined()
    expect(row.updates).toBe(24)
    expect(row.receiver?.state).toEqual(world)
    expect(row.snapshot).toBe(snapshots[index])
  }
})

test("modeled bandwidth separates propagation from serialization and queueing", () => {
  const updates = Array.from({ length: 10 }, () => ({ bytes: 6400, readyMs: 2, applyMs: 1 }))
  expect(replayAtBandwidth(updates, 0, 40)).toBe(43)
  expect(replayAtBandwidth(updates, 10_000, 40)).toBeCloseTo(48.12)
  expect(replayAtBandwidth(updates, 256, 40)).toBe(1593)
})
