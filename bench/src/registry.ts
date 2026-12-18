// Case and implementation registry. Kept free of heavy imports so the orchestrator never loads patchpack.
import { stateLabels, SCALE_OPS, SCALE_SIZES, SCALE_BATCH } from "./model.ts"

export const SERIALIZERS = ["json", "notepack", "msgpack", "msgpackr", "msgpackr-rec", "cborx"]
export const IMPLS = ["patchpack", "patchpack-untyped", ...SERIALIZERS, "colyseus", "avsc"]
export const PP_IMPLS = ["patchpack", "patchpack-untyped"]
/** the cells of the `browser` variant (the script bundle): full state and patch streams, typed and untyped (maps) */
export const BROWSER_CELL = (caseId: string, impl: string): boolean =>
  PP_IMPLS.includes(impl) && (caseId.startsWith("state/") || caseId.startsWith("stream/"))


export interface CaseDef { id: string, group: string, label: string, impls: string[] }

const STATE_SIZES = ["tiny", "small", "large", "deep"]
export const STREAMS: [string, "mixed" | "primitive", boolean][] = [
  ["mixed", "mixed", false], ["mixed+old", "mixed", true], ["primitive", "primitive", false], ["primitive+old", "primitive", true],
]
const SCALE_IMPLS = ["patchpack", "patchpack-untyped", "json", "colyseus"]

export const CASES: CaseDef[] = [
  ...STATE_SIZES.flatMap((s) => (["encode", "decode"] as const).map((d) => ({
    id: `state/${s}/${d}`, group: "state", label: `${d} full state, ${stateLabels[s]}`, impls: IMPLS }))),
  ...STREAMS.flatMap(([name]) => (["encode", "decode"] as const).map((d) => ({
    id: `stream/${name}/${d}`, group: "stream", label: `${d} 1 000 patches (${name}) on chat 50 users / 1 000 messages`,
    impls: IMPLS.filter((i) => i !== "avsc" && !(i === "colyseus" && name.endsWith("+old"))) }))),
  ...SCALE_OPS.flatMap((op) => SCALE_SIZES.flatMap((n) => (["encode", "decode"] as const).map((d) => ({
    id: `scale/${op}/${n}/${d}`, group: "scale", label: `${d} ${SCALE_BATCH} × ${op} on chat ${n} users / ${n} messages`, impls: SCALE_IMPLS })))),
  ...["types-classes", "types-arrays", "build-small", "build-large"].map((w) => ({
    id: `schema/${w}`, group: "schema", label: `schema: ${w}`, impls: w.startsWith("types") ? ["patchpack", "avsc"] : ["patchpack"] })),
]

