import { spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"

const server = spawn(process.execPath, [fileURLToPath(new URL("./server.mts", import.meta.url))], {
  env: { ...process.env, PATCHPACK_DEMO_PORT: "0" },
  stdio: ["ignore", "pipe", "inherit"],
})
const lines = createInterface({ input: server.stdout })
try {
  const ready = await Promise.race([
    once(lines, "line").then(([line]) => line),
    once(server, "exit").then(([code]) => { throw new Error(`Game server exited early (${code})`) }),
  ])
  const endpoint = /http:\/\/127\.0\.0\.1:[0-9]+\/stream/.exec(ready)?.[0]
  assert.ok(endpoint, ready)
  const tests = fileURLToPath(new URL("../Tests", import.meta.url))
  const client = spawn(process.env.PATCHPACK_DOTNET ?? "dotnet", [
    "run", "--project", tests, "-c", "Release", "--no-build", "--", "--stream", endpoint + "?frames=24",
  ], { stdio: "inherit" })
  const [code] = await once(client, "exit")
  assert.equal(code, 0)
} finally {
  lines.close()
  server.kill()
}
