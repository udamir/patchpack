import { createRequire } from "node:module"
import assert from "node:assert/strict"
import { productionJournal } from "../../../mosx/benchmarks/tick/production.mjs"
import { makeTrace, scenarios } from "../../../mosx/benchmarks/rpg/world.mjs"
import { genres, genreTraces } from "../../../mosx/benchmarks/rpg/genres.mjs"

const [file, baseline, game, check] = process.argv.slice(2)
const require = createRequire(import.meta.url)
const impl = require(file)
const reference = require(baseline)
const journalPath = require.resolve("../../../mosx/dist/tick/journal.js")
const link = createRequire(journalPath)
const entry = link.resolve("patchpack")
const original = link("patchpack")
// Keep this historical benchmark on prepared operations even when the Mosx
// adapter supplies locations. Only the fixture's /world collection is mapped.
let Encoder
const escape = key => key.replaceAll("~","~0").replaceAll("/","~1")
class PreparedFixture {
  constructor(opts) { this.encoder = new Encoder(opts) }
  reset(state) { return this.encoder.reset(state) }
  bindState(state, listener) {
    const packet = this.reset(state)
    const root = {}
    this.world = {path:"/world"}
    listener(state, root)
    listener(state.world, this.world, root, "world")
    this.attach = (key,value) => listener(value, { path:"/world/"+escape(key), cache:new Map() },this.world,key)
    for (const [key,value] of Object.entries(state.world)) this.attach(key,value)
    return packet
  }
  beginBatch() {
    const ops = []
    const structural = (op,key,value) => {
      const path = "/world/"+escape(key)
      ops.push(op==="remove" ? {op,path} : {op,path,value})
      if (op!=="remove") this.attach(key,value)
    }
    return {
      get length() { return ops.length },
      patch: patch => ops.push(patch),
      addAt: (_,key,value) => structural("add",key,value),
      removeAt: (_,key) => structural("remove",key),
      replaceAt: (loc,key,value) => {
        if(loc===this.world) return structural("replace",key,value)
        let update=loc.cache.get(key)
        if (!update) {
          loc.handle ??= this.encoder.prepareObject(loc.path)
          const field = loc.handle && this.encoder.prepareObjectField(loc.handle,key)
          update = field ? {field,value} : {op:"replace",path:loc.path+"/"+escape(key),value}
          loc.cache.set(key,update)
        }
        update.value=value
        ops.push(update)
      },
      finish: () => {
        const bytes=this.encoder.encodePrepared(ops)
        ops.length=0
        return bytes
      },
    }
  }
}
require.cache[entry].exports = { ...original, PatchEncoder: PreparedFixture }
const api = require("../../../mosx/dist/index.js")
require.cache[entry].exports = original
const config = genres[game] ?? { ...scenarios.capital, hz:20, substeps:1, inventorySlots:96, patrolPeriod:32, travelPeriod:32 }
const trace = (genreTraces[game] ?? makeTrace)(config,150,1937)
const start = codec => productionJournal(api, codec, trace, () => {}, { substeps:config.substeps, prepareDelay:0 })
const snapshots = [], frames = []
Encoder = class extends reference.PatchEncoder {
  reset(value) {
    const bytes=super.reset(value)
    this.stream=snapshots.push(bytes)-1
    return bytes
  }
  encodePrepared(ops) {
    const bytes=super.encodePrepared(ops)
    frames.push([this.stream,bytes])
    return bytes
  }
}
const oracle=start(reference)
for (const step of trace.steps) oracle.publish(step)
oracle.close()
assert.ok(frames.length>0)
const now=()=>performance.now()*1e6
const median=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)]
const runs=[]
const counts={objects:0,fields:0,prepared:0,numbers:0,bytes:0,ops:0,frames:0}
let stats, verify, measured, frame, stream, audit
Encoder = class extends impl.PatchEncoder {
  constructor(opts) {
    const then=now()
    super(opts)
    stats.create+=now()-then
  }
  reset(value) {
    const then=now()
    const bytes=super.reset(value)
    stats.reset+=now()-then
    this.stream=stream++
    if(verify) assert.deepEqual(bytes,snapshots[this.stream])
    return bytes
  }
  prepareObject(path) {
    const then=now()
    const obj=super.prepareObject(path)
    if(measured) stats.register+=now()-then
    if(audit && measured) counts.objects++
    return obj
  }
  prepareObjectField(obj,key) {
    const then=now()
    const field=super.prepareObjectField(obj,key)
    if(measured) stats.register+=now()-then
    if(audit && measured) counts.fields++
    return field
  }
  encodePrepared(ops) {
    const then=now()
    const bytes=super.encodePrepared(ops)
    if(measured) stats.encode+=now()-then
    if(verify) {
      assert.equal(this.stream,frames[frame][0])
      assert.deepEqual(bytes,frames[frame][1])
    }
    if(audit && measured) {
      counts.frames++
      counts.bytes+=bytes.length
      counts.ops+=ops.length
      for(const op of ops) if(op.field) {
        counts.prepared++
        if(typeof op.value==="number") counts.numbers++
      }
    }
    frame++
    return bytes
  }
}
const repeats=Number(process.env.REPEATS ?? 8)
for(let pass=-3;pass<repeats;pass++){
  verify=pass===-3 && check==="check"
  audit=pass===-3
  stats={create:0,reset:0,register:0,encode:0,decode:0}
  stream=frame=0
  measured=false
  const runtime=start(impl)
  let begin=0
  for(let i=0;i<150;i++){
    if(i===30){begin=frame;measured=true}
    runtime.publish(trace.steps[i])
  }
  runtime.close()
  assert.equal(stream,snapshots.length)
  assert.equal(frame,frames.length)
  const decoders=snapshots.map(bytes=>{
    const d=new impl.PatchDecoder()
    d.decodeState(bytes)
    return d
  })
  const refs=verify && snapshots.map(bytes=>{
    const d=new reference.PatchDecoder()
    d.decodeState(bytes)
    return d
  })
  let sum=0
  for(let i=0;i<frames.length;i++){
    const [id,bytes]=frames[i]
    const before=now()
    const ops=decoders[id].decode(bytes)
    if(i>=begin) stats.decode+=now()-before
    if(verify) assert.deepEqual(ops,refs[id].decode(bytes))
    if(i>=begin) sum+=ops.length
  }
  assert.equal(sum,counts.ops)
  if(pass>=0) runs.push(stats)
}
const result={counts,streams:snapshots.length}
for(const key of Object.keys(stats)){
  result[key]=median(runs.map(r=>r[key])) / 1000 / (["reset","create"].includes(key)?1:120)
}
console.log(JSON.stringify(result))
