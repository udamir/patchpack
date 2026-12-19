import { execFileSync } from "node:child_process"
import { join, resolve } from "node:path"
import { mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import assert from "node:assert/strict"

const cwd = import.meta.dirname
const out = resolve(process.env.PP_BUILD ?? join(cwd, "../.build"))
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, encoding:"utf8" }).trim()
mkdirSync(out, { recursive:true })
const header = join(out,"json.hpp")
assert.equal(createHash("sha256").update(readFileSync(header)).digest("hex"),
  "aaf127c04cb31c406e5b04a63f1ae89369fccde6d8fa7cdda1ed4f32dfc5de63")
assert.ok(!process.env.PP_PROFILE, "Unset PP_PROFILE for timing runs")
console.log(run("dotnet","build","Pairs.csproj","--disable-build-servers","-c","Release"))
const cpp = join(out,"pairs")
run("clang++","-std=c++20","-g","-O3","-I"+out,"-I../../cpp","pairs.cpp","-o",cpp)
const dll = "bin/Release/net10.0/Pairs.dll"
const results = {}
for (const workload of ["ordered","shuffled"]) {
  const file = join(out,workload)
  const js = () => JSON.parse(run(process.execPath,"world.mjs",workload,file))
  const reference = js()
  function parse(output) {
    return Object.fromEntries(output.split("\n").map(line => {
      const [name,p50,p95,sink,alloc] = line.split(" ")
      assert.ok(+p50 > 0 && +p95 >= +p50)
      const sum = name==="decode" || name.endsWith("Named") ? 97*120 :
        name.endsWith("Decode") ? 7260 : name==="fixedEncode" ? 193*120 : Math.round(reference.bytes*120)
      assert.equal(+sink,600*sum,name)
      if (alloc && (name.endsWith("Decode") || name==="pairEncode")) assert.equal(+alloc,0,name)
      return [name,[+p50,+p95,...(alloc ? [+alloc/60000] : [])]]
    }))
  }
  const tests = {JS:js, CPP:() => parse(run(cpp,file)), CS:() => parse(run("dotnet",dll,file))}
  const rounds = results[workload] = []
  for (const order of ["012","120","201","210","102","021"]) {
    const round = {}
    for (const i of order) {
      const name = Object.keys(tests)[i]
      round[name] = tests[name]()
    }
    rounds.push(round)
  }
  const summary = {}
  for(const name of Object.keys(tests)) {
    for(const key of Object.keys(rounds[0][name])) {
      if(key==="bytes") continue
      const values = i => rounds.map(r => r[name][key][i]).sort((a,b)=>a-b)
      const mid = i => (values(i)[2]+values(i)[3])/2
      const times = values(0)
      summary[name+" "+key] = [mid(0), mid(1), times[0], times.at(-1), ...(name==="CS"?[mid(2)]:[])].map(x=>+x.toFixed(2))
    }
  }
  console.log(workload, reference.bytes, "bytes. Median p50, p95, min/max p50 in ns/frame, C# B/frame")
  console.table(summary)
  writeFileSync(join(out,"poc-results.json"), JSON.stringify(results,null,2)+"\n")
}
