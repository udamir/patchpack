import { build } from "./build.mjs"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"

const dir=mkdtempSync(join(tmpdir(),"pp-registry-"))
const worker=fileURLToPath(new URL("./worker.mjs",import.meta.url))
const names=["base","repeat","shared","slots","eager","numeric","combined"]
const results={}
const rounds=Number(process.env.ROUNDS ?? 6)
try {
  const files=Object.fromEntries(names.map(name=>[name,build(dir,name)]))
  for(const game of process.argv.length>2 ? process.argv.slice(2) : ["rpg","fps","arcade","racing"]){
    const rows=results[game]=Object.fromEntries(names.map(k=>[k,[]]))
    for(let n=0;n<rounds;n++){
      const order=[...names.slice(n%names.length),...names.slice(0,n%names.length)]
      for(const k of n%2 ? order.reverse() : order){
        const raw=execFileSync(process.execPath,[worker,files[k],files.base,game,n===0?"check":"time"],{encoding:"utf8"})
        const sample=JSON.parse(raw)
        assert.deepEqual(sample.counts,rows.base[0]?.counts ?? sample.counts)
        rows[k].push(sample)
      }
      console.log(game,n+1)
    }
    const median=a=>{a.sort((a,b)=>a-b);return (a[Math.floor(a.length/2)]+a[Math.floor((a.length-1)/2)])/2}
    console.log(rows.base[0].counts)
    console.table(Object.fromEntries(names.map(k=>[k,Object.fromEntries(["create","reset","register","encode","decode"].map(m=>[m,+median(rows[k].map(r=>r[m])).toFixed(2)]))])))
    const out=new URL("../results/",import.meta.url)
    mkdirSync(out,{recursive:true})
    writeFileSync(new URL("registration.json",out),JSON.stringify({node:process.version,rounds,results},null,2))
  }
} finally { rmSync(dir,{recursive:true,force:true}) }
