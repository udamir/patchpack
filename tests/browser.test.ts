import { describe, test, expect } from "vite-plus/test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { buildSync } from "esbuild"
import { options } from "../scripts/build-browser.mjs"

// The shipped browser bundles: built with the options of `pnpm build` (prepack), in memory (the test never
// writes into the repository), then loaded as a <script> would load them, into a context that has only the
// globals a browser offers.
const bundle = (minify: boolean): string => buildSync({ ...options(minify), write: false }).outputFiles![0].text

describe.each([false, true])("browser bundle, minified: %s", (minify) => {
  const code = bundle(minify)
  const context: any = { TextEncoder, TextDecoder, crypto }
  runInNewContext(code, context)
  const { PatchPack, PatchEncoder, PatchDecoder, applyDecodedPatches } = context.patchpack

  test("a banner with the version, and no module syntax", () => {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
    expect(code.startsWith(`/* patchpack@${version} | MIT */`)).toBe(true)
    expect(code).not.toMatch(/^\s*(import|export)\s/m)
  })

  test("state and patches round trip through the global", () => {
    const state = { users: { "1": { name: "Foo" } }, objects: [{ id: 1, name: "obj1" }, null] }
    const server = new PatchPack({ State: ["users", "objects"], User: ["name", "info"], Object: ["id", "name"] })
    const client = new PatchPack()
    expect(JSON.stringify(client.decodeState(server.encodeState(state)))).toBe(JSON.stringify(state))
    for (const patch of [
      { op: "add", path: "/users/2", value: { name: "Abc" } },
      { op: "replace", path: "/objects/1", value: { id: 4, name: "foo" } },
      { op: "remove", path: "/users/1" },
    ]) {
      expect(JSON.stringify(client.decodePatch(server.encodePatch(patch)))).toBe(JSON.stringify(patch))
    }
    const enc = new PatchEncoder({ sessionCheck: true })
    const dec = new PatchDecoder()
    const decodedState = dec.decodeState(enc.reset({ a: [1] }))
    const patches = dec.decode(enc.encode([{ op: "add", path: "/a/-", value: 2 }]))
    expect(JSON.stringify(patches)).toBe('[{"op":"add","path":"/a/1","value":2}]')
    applyDecodedPatches(decodedState, patches)
    expect(JSON.stringify(decodedState)).toBe('{"a":[1,2]}')
  })
})
