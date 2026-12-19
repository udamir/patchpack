// Render stored process samples as Markdown. Timings are microseconds.
import { readFileSync } from "node:fs"
const read = name => JSON.parse(readFileSync(new URL("../results/" + name + ".json", import.meta.url)))
const {results,node,rounds}=read("registration")
const median = data => {
  const x = [...data].sort((a,b)=>a-b)
  return (x[Math.floor(x.length/2)] + x[Math.floor((x.length-1)/2)])/2
}
const games=Object.entries(results)
const row = cells => console.log("| "+cells.join(" | ")+" |")
console.log("# Registration experiment results\n")
console.log("Node "+node+", "+rounds+" processes per variant per game. [Method and analysis](README.md).\n")
console.log("## Measured workload\n")
row(["Game","Streams","Frames","Operations","Prepared","Numeric prepared","Object preparations","Field preparations","Bytes/tick"])
row(["---",...Array(8).fill("---:")])
for(const [game,variants] of games){
  const {counts:c,streams}=variants.base[0]
  row([game,streams,c.frames,c.ops,c.prepared,c.numbers,c.objects,c.fields,(c.bytes/120).toFixed(1)])
}
console.log("\n## Codec times\n")
console.log("All times in µs. Creation and snapshot reset sum the streams at initialization. The last three columns are per tick across unique streams. Encode and decode show the median and the range of process medians in parentheses.\n")
for(const [game,variants] of games){
  console.log("### "+game+"\n")
  row(["Variant","Create","Reset","Register","Encode","Decode"])
  row(["---",...Array(5).fill("---:")])
  for(const [name,runs] of Object.entries(variants)){
    row([name,...["create","reset","register","encode","decode"].map(k=>{
      const values=runs.map(r=>r[k])
      const range=["encode","decode"].includes(k) ? " ("+Math.min(...values).toFixed(2)+"–"+Math.max(...values).toFixed(2)+")" : ""
      return median(values).toFixed(2)+range
    })])
  }
  console.log()
}
const memory=read("registration-memory")
console.log("## Approximate retained KiB per session\n")
row(["Strategy","Snapshot only","Two fields on 410 actors","Two fields on all 4,096 actors"])
row(["---","---:","---:","---:"])
for(const [name,runs] of Object.entries(memory)){
  row([name,...[0,1,2].map(i=>Math.round(median(runs.map(r=>r.memory[i]))/1024))])
}
console.log("\n## Snapshot bytes\n")
row(["Actors","Embedded definitions","Predeclared"])
row(["---:","---:","---:"])
for(const values of memory.base[0].snapshots) row(values)
