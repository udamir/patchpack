// Isolated experiments. Apply small source edits only to an ephemeral copy.
// Fail on source drift rather than quietly benchmarking an identical build.
import { cpSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { buildSync } from "esbuild"

export function build(dir, variant) {
  const root = join(dir, variant)
  cpSync(new URL("../../src", import.meta.url), root, { recursive: true })
  function edit(file, pattern, replacement) {
    const path = join(root, file + ".ts")
    const src = readFileSync(path, "utf8")
    const result = src.replace(pattern, replacement)
    if (src === result) throw Error("Source changed in " + file + ": " + pattern)
    writeFileSync(path, result)
  }
  // Restore the original short-byte-only baseline in this historical experiment.
  edit("encoder", 'if (typeof value === "number" && parent < 16384', 'if (typeof value === "number" && (value >>> 0) === value && value < 256 && parent < 16384')
  edit("encoder", '      if ((value >>> 0) !== value || value >= 256) { w.pos = p; w.num(value); return }\n', '')
  if (variant === "shared") {
    // All channels of one journal pass the same immutable definitions by reference.
    edit("encoder", "export class PatchEncoder {", `const registryCache = new WeakMap()
export class PatchEncoder {`)
    edit("encoder", 'this.registry = registry ?? TypeRegistry.from(o["types"])', `
    const defs = o["types"]
    this.registry = registry ?? registryCache.get(defs) ?? TypeRegistry.from(defs)
    if (defs && !registry) registryCache.set(defs, this.registry)`)
  }
  if (["slots", "eager", "combined"].includes(variant)) {
    // Store canonical, immutable capabilities on the existing per-node identity.
    // Free/reset already drops the whole identity. Equality rejects stale/foreign handles.
    edit("encoder", "identity: identities[parent] ??= {}", "identity: identities[parent] ??= []")
    edit("encoder", /    const field = \{\} as PreparedField[\s\S]*?return field\n/, `    return address.identity[pos] ??= Object.freeze({parent:address.parent,pos})
`)
    edit("encoder", /    const field = this.handles\?\.get\(patch.field\)[\s\S]*?t.kid\(field.parent, field.pos\) !== -1/, `    const field = patch.field
    const t = this.nodes
    if (!field || t.identities?.[field.parent]?.[field.pos] !== field || t.kid(field.parent,field.pos) !== -1`)
  }
  if (variant === "eager") {
    edit("schema/nodes", "    this.live++", `    this.live++
    if (this.server && kind === TYPED_NODE) {
      const row = (this.identities ??= [])[id] = []
      for (let i=0; i<size; i++) row.push(Object.freeze({parent:id,pos:i}))
    }`)
  }
  if (["numeric", "combined"].includes(variant)) {
    edit("encoder", '(value >>> 0) === value && value < 256 && parent < 16384', 'parent < 16384')
    edit("encoder", /      w.ensure\(6\)\n      const b = w.buf/, '      w.ensure(12)\n      const b = w.buf')
    edit("encoder", /      if \(value < 128\) \{ b\[p\+\+\] = value \}[\s\S]*?w.pos = p\n/, `      w.pos = p
      w.num(value)
`)
    edit("decoder", "      } else if (!(value < 128)) { return }", `      } else if (value >= FIXNEG) {
        value -= 256
      } else if (value === UINT || value === NEGINT || value === FLOAT32 || value === FLOAT64) {
        this.poisoned = true
        r.pos = p
        value = this.scalar(value)
        p = r.pos
      } else if (!(value < 128)) { return }`)
  }
  const outfile = join(dir, variant + ".cjs")
  buildSync({ entryPoints: [join(root,"index.ts")], bundle:true, platform:"neutral",
    target:"es2020", format:"cjs", legalComments:"none", outfile })
  return outfile
}
