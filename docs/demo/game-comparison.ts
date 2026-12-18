import { advanceGame, createGame, gameIntervalMs } from "./game"
import { createGameTransport } from "./game-colyseus"
import { startStream } from "./stream"

export const comparisonRates = [0, 256, 2000, 10000] as const
export const comparisonUpdates = 120
type Update = { bytes: number; readyMs: number; applyMs: number }

export function replayAtBandwidth(updates: readonly Update[], bandwidthKbps: number, propagationMs: number) {
  let linkFreeAt = 0
  let clientFreeAt = 0
  const delays = updates.map(({ bytes, readyMs, applyMs }, index) => {
    const changedAt = index * gameIntervalMs
    linkFreeAt = Math.max(linkFreeAt, changedAt + readyMs) + (bandwidthKbps ? bytes * 8 / bandwidthKbps : 0)
    clientFreeAt = Math.max(clientFreeAt, linkFreeAt + propagationMs) + applyMs
    return clientFreeAt - changedAt
  }).sort((a, b) => a - b)
  return delays[Math.ceil(delays.length * 0.95) - 1]!
}

export async function compareGame(propagationMs: number, signal?: AbortSignal) {
  let world = createGame()
  const stream = startStream(world, undefined, [createGameTransport()])
  const traces: Update[][] = stream.rows.map(() => [])
  for (let i = 0; i < comparisonUpdates; i++) {
    signal?.throwIfAborted()
    const startedAt = performance.now()
    world = advanceGame(world)
    stream.send(world, { startedAt })
    for (const [index, row] of stream.rows.entries()) {
      if (!row.latest || row.error) throw new Error(`${row.name}: ${row.error ?? "missing update"}`)
      traces[index]!.push({
        bytes: row.latest.byteLength,
        readyMs: stream.prepareMs + row.encodeMs,
        applyMs: row.applyMs,
      })
    }
    if ((i + 1) % 12 === 0) await new Promise(resolve => setTimeout(resolve, 0))
  }
  return stream.rows.map((row, index) => {
    const trace = traces[index]!
    const snapshot = row.snapshot!.byteLength
    return {
      name: row.name,
      snapshot,
      bytesPerUpdate: (row.totalBytes - snapshot) / comparisonUpdates,
      totalBytes: row.totalBytes,
      p95: comparisonRates.map(rate => replayAtBandwidth(trace, rate, propagationMs)),
    }
  })
}
