// Memory and join control. Run independently from throughput measurements.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "./build.mjs"

const keys=Array.from({length:12},(_,i)=>"f"+i)
const types={World:["units"],Actor:keys}
const state=size=>({units:Object.fromEntries(Array.from({length:size},(_,i)=>["id"+i,Object.fromEntries(keys.map((k,j)=>[k,(i+j)&255]))]))})
const require=createRequire(import.meta.url)
function measure(file){
  const {PatchEncoder,PatchDecoder}=require(file)
  const snapshots=[]
  for(const size of [8,128,4096]){
    const world=state(size)
    const enc=new PatchEncoder({types})
    const full=enc.reset(world)
    const patch=enc.encode({op:"replace",path:"/units/id0/f0",value:7})
    const declared=enc.reset(world,{types:false})
    assert.deepEqual(enc.encode({op:"replace",path:"/units/id0/f0",value:7}),patch)
    assert.throws(()=>new PatchDecoder().decodeState(declared), e=>e.code==="OUT_OF_SYNC")
    for (const [packet,options] of [[full,{}],[declared,{types}]]){
      const dec=new PatchDecoder(options)
      assert.deepEqual(dec.decodeState(packet),world)
      assert.deepEqual(dec.decode(patch),[{op:"replace",path:"/units/id0/f0",value:7}])
    }
    snapshots.push([size,full.length,declared.length])
  }
  const root=state(4096)
  const keep=[]
  const paths=Object.keys(root.units).map(id=>"/units/"+id)
  function register(enc,limit){
    const handles=[]
    for(let i=0;i<limit;i++){
      const obj=enc.prepareObject(paths[i])
      handles.push(obj,enc.prepareObjectField(obj,"f0"),enc.prepareObjectField(obj,"f1"))
    }
    keep.push(handles)
  }
  const warm=new PatchEncoder({types})
  warm.reset(root)
  register(warm,4096)
  const usage=()=>{
    global.gc()
    global.gc()
    const {heapUsed,arrayBuffers}=process.memoryUsage()
    return heapUsed+arrayBuffers
  }
  const memory=[]
  const start=usage()
  const sessions=6
  const codecs=Array.from({length:sessions},()=>{
    const enc=new PatchEncoder({types})
    enc.reset(root)
    return enc
  })
  memory.push((usage()-start)/sessions)
  for(const [from,to] of [[0,410],[410,4096]]){
    for(const enc of codecs) {
      const handles=[]
      for(let i=from;i<to;i++){
        const obj=enc.prepareObject(paths[i])
        handles.push(obj,enc.prepareObjectField(obj,"f0"),enc.prepareObjectField(obj,"f1"))
      }
      keep.push(handles)
    }
    memory.push((usage()-start)/sessions)
  }
  assert.equal(keep.length,13)
  assert.ok(codecs.every(c=>c.stats.nodes===4098))
  return {snapshots,memory}
}
if(process.argv[2]) console.log(JSON.stringify(measure(process.argv[2])))
else {
  const dir=mkdtempSync(join(tmpdir(),"pp-footprint-"))
  try {
    const results={}
    for(const name of ["base","shared","slots","eager"]){
      const file=build(dir,name)
      const runs=results[name]=Array.from({length:3},()=>JSON.parse(execFileSync(process.execPath,["--expose-gc",import.meta.filename,file],{encoding:"utf8"})))
      console.log(name,runs[0].snapshots, runs[0].memory.map((_,i)=>Math.round(runs.map(r=>r.memory[i]).sort((a,b)=>a-b)[1]/1024)))
    }
    const out=new URL("../results/",import.meta.url)
    mkdirSync(out,{recursive:true})
    writeFileSync(new URL("registration-memory.json",out),JSON.stringify(results,null,2))
  } finally { rmSync(dir,{recursive:true,force:true}) }
}
