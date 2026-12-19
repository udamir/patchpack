import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "./build.mjs"

// Sample separately from headline timings. Count self samples only under the
// encoder/decoder calls. The whole worker GC share includes trace construction.
const dir=mkdtempSync(join(tmpdir(),"pp-profile-"))
try {
  const file=build(dir,"base")
  const worker=fileURLToPath(new URL("./worker.mjs",import.meta.url))
  for(const game of ["rpg","fps","arcade","racing"]){
    execFileSync(process.execPath,["--cpu-prof","--cpu-prof-dir="+dir,
      "--cpu-prof-interval=80","--cpu-prof-name="+game+".cpuprofile",
      worker,file,file,game,"time"],{env:{...process.env,REPEATS:"24"}})
    const {nodes,samples}=JSON.parse(readFileSync(join(dir,game+".cpuprofile")))
    const byId=new Map(nodes.map(n=>[n.id,n]))
    const groups=new Map()
    function visit(id,group){
      const {callFrame:{url,functionName},children}=byId.get(id)
      if(url.endsWith("base.cjs") && ["encodePrepared","decode"].includes(functionName)) group=functionName
      groups.set(id,group)
      for(const child of children??[]) visit(child,group)
    }
    visit(nodes[0].id)
    const gc=samples.filter(id=>byId.get(id).callFrame.functionName==="(garbage collector)").length
    console.log(game,"GC %",(100*gc/samples.length).toFixed(1))
    for(const group of ["encodePrepared","decode"]){
      const hits=new Map()
      let total=0
      for(const id of samples){
        if(groups.get(id)!==group) continue
        total++
        const key=byId.get(id).callFrame.functionName
        hits.set(key,(hits.get(key)??0)+1)
      }
      console.log(group,total,[...hits].sort((a,b)=>b[1]-a[1]).slice(0,6)
        .map(([k,n])=>k+" "+(100*n/total).toFixed(1)+"%").join(", "))
    }
  }
} finally { rmSync(dir,{recursive:true,force:true}) }
