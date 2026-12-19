import { once } from "node:events"
import { createServer, type ServerResponse } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { PatchEncoder, type JsonPatch } from "patchpack"

const host = "127.0.0.1"
const port = Number(process.env["PATCHPACK_DEMO_PORT"] ?? 4317)

async function send(response: ServerResponse, frame: Uint8Array, signal: AbortSignal) {
  const size = Buffer.allocUnsafe(4)
  size.writeUInt32LE(frame.byteLength)
  response.cork()
  response.write(size)
  const ready = response.write(frame)
  response.uncork()
  if (!ready) await once(response, "drain", { signal })
}

async function stream(response: ServerResponse, frames: number) {
  const closed = new AbortController()
  response.once("close", () => closed.abort())
  const { signal } = closed
  const encoder = new PatchEncoder({
    sessionCheck: true,
    types: { World: ["tick", "units"], Unit: ["x", "y", "hp"] },
  })
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    "cache-control": "no-store",
  })
  try {
    await send(response, encoder.reset({
      tick: 0,
      units: { alpha: { x: 0, y: 1, hp: 100 }, beta: { x: 13, y: 3, hp: 100 } },
    }), signal)
    for (let tick = 1; tick <= frames; tick++) {
      await delay(50, undefined, { signal })
      const patches: JsonPatch[] = [
        { op: "replace", path: "/tick", value: tick },
        { op: "replace", path: "/units/alpha/x", value: tick % 14 },
        { op: "replace", path: "/units/beta/x", value: 13 - tick % 14 },
        { op: "replace", path: "/units/beta/hp", value: 100 - tick % 10 * 10 },
      ]
      if (tick % 12 === 4) patches.push({ op: "add", path: "/units/scout", value: { x: 7, y: 5, hp: 60 } })
      if (tick % 12 === 8) patches.push({ op: "remove", path: "/units/scout" })
      await send(response, encoder.encode(patches), signal)
    }
    response.end()
  } catch (error) {
    if (!signal.aborted) {
      console.error(error)
      response.destroy()
    }
  }
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost")
  if (request.method !== "GET" || url.pathname !== "/stream") {
    response.writeHead(404).end("GET /stream")
    return
  }
  const value = url.searchParams.get("frames")
  const frames = value == null ? Infinity : Number(value)
  if (value != null && (!Number.isSafeInteger(frames) || frames < 0)) {
    response.writeHead(400).end("frames must be a non-negative integer")
    return
  }
  void stream(response, frames)
})
server.listen(port, host, () => {
  const address = server.address()
  if (typeof address !== "object" || address == null) throw new Error("Missing HTTP listener address")
  console.log(`PatchPack Unity demo listening at http://${host}:${address.port}/stream`)
})
