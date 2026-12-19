// Additional compatibility gates for experiments, independent of game traces.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "./build.mjs"

const require=createRequire(import.meta.url)
const dir=mkdtempSync(join(tmpdir(),"pp-check-"))
try {
  const base=require(build(dir,"base"))
  const types={Actor:["x","y","hp"],ObjectWithEscape:["a/b","~x"]}
  const state={units:[{x:1,y:2},{x:3,y:4}],other:{"a/b":true,"~x":false}}
  for(const name of ["shared","slots","eager","numeric","combined"]){
    const {PatchEncoder,PatchDecoder}=require(build(dir,name))
    const enc=new PatchEncoder({types}), other=new PatchEncoder({types})
    const ref=new base.PatchEncoder({types})
    const dec=new PatchDecoder(), plain=new base.PatchDecoder()
    const snap=enc.reset(state)
    assert.deepEqual(snap,ref.reset(state))
    other.reset(state)
    dec.decodeState(snap)
    plain.decodeState(snap)
    const field=enc.prepareField("/units/1/x")
    const gone=enc.prepareField("/units/0/y")
    const escaped=enc.prepareField("/other/a~1b")
    const bad=f=>assert.throws(f,e=>e.code==="BAD_PATH")
    bad(()=>other.encodePrepared([{field,value:1}]))
    bad(()=>enc.encodePrepared([{field:{...field},value:2}]))
    const compare=(ops,patches)=>{
      const packet=enc.encodePrepared(ops)
      assert.deepEqual(packet,ref.encode(patches))
      assert.deepEqual(dec.decode(packet),plain.decode(packet))
    }
    const remove={op:"remove",path:"/units/0"}
    compare([remove,{field,value:9},{field:escaped,value:false}],[remove,
      {op:"replace",path:"/units/0/x",value:9},{op:"replace",path:"/other/a~1b",value:false}])
    const add={op:"add",path:"/units/1",value:{x:4,y:3}}
    compare([add],[add])
    bad(()=>enc.encodePrepared([{field:gone,value:2}]))
    const values=[0,-0,127,128,255,256,16384,-1,-32,-33,-2147483648,2**31,2**50+1,
      Number.MAX_SAFE_INTEGER,Number.MIN_VALUE,Infinity,-Infinity,NaN,Math.fround(2.7),2.7,"x",true,null]
    compare(values.map(value=>({field,value})),values.map(value=>({op:"replace",path:"/units/0/x",value})))
    const bytes=enc.encodePrepared([{field,value:Math.PI}])
    for(let i=1;i<bytes.length;i++){
      const d=new PatchDecoder()
      d.decodeState(enc.snapshot({...state,units:[{x:Math.PI,y:4},{x:4,y:3}]}))
      assert.throws(()=>d.decode(bytes.subarray(0,i)))
    }
    enc.reset(state)
    bad(()=>enc.encodePrepared([{field,value:1}]))
    console.log(name,"passed")
  }
} finally { rmSync(dir,{recursive:true,force:true}) }
