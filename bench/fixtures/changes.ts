import type { JsonPatch } from "../../src/types"

const unit = () => ({ x: 7, y: 9, hp: 100 })
export const types = { Unit: ["x", "y", "hp"], Clock: ["tick"] }
export const options = { fields: ["x", "y"], prefix: "/clock/tick" } as const
export const world = (size: number) => ({
  units: Object.fromEntries(Array.from({ length: size }, (_, i) => ["u" + i, unit()])),
  squad: [unit()],
  clock: { tick: 1 },
  extra: { seed: 1 },
})
export const paths = (size: number) => [
  ...Array.from({ length: size }, (_, i) => "/units/u" + i),
  "/squad/0",
]

const add = (path: string, value: unknown): JsonPatch => ({ op: "add", path, value })
const replace = (path: string, value: unknown): JsonPatch => ({ op: "replace", path, value })
const remove = (path: string): JsonPatch => ({ op: "remove", path })

// One repeatable cycle. The last registration is a guest, so the fixed layout
// can drop it without renumbering anyone. Each change is followed by movement.
export interface Change {
  name: string
  edits: JsonPatch[]
  action:
    | "keep"
    | "rebuild"
    | "join"
    | "leave"
    | "shift"
    | "restore"
    | "refresh"
    | "prefix"
    | "squad"
}
const guest = "/units/guest"
const portal = "/extra/gate~1a"
export const changes: Change[] = [
  {
    name: "scalar and old value",
    edits: [{ op: "replace", path: "/units/u0/hp", value: 80, oldValue: 100 }],
    action: "keep",
  },
  {
    name: "scalar type changes",
    edits: [
      replace("/units/u0/hp", null),
      replace("/units/u0/hp", true),
      replace("/units/u0/hp", "full"),
      replace("/units/u0/hp", 100),
    ],
    action: "keep",
  },
  { name: "typed spawn", edits: [add(guest, unit())], action: "join" },
  {
    name: "undeclared object",
    edits: [add(portal, { target: "town", effects: [1, 2] })],
    action: "rebuild",
  },
  { name: "map field add", edits: [add(portal + "/cost", 3)], action: "keep" },
  { name: "map field remove", edits: [remove(portal + "/cost")], action: "keep" },
  { name: "array append", edits: [add(portal + "/effects/2", unit())], action: "rebuild" },
  { name: "nested subtree removal", edits: [remove(portal)], action: "rebuild" },
  { name: "unrelated typed field removed", edits: [remove(guest + "/hp")], action: "rebuild" },
  { name: "typed field restored", edits: [add(guest + "/hp", 100)], action: "keep" },
  { name: "array insert before target", edits: [add("/squad/0", unit())], action: "shift" },
  { name: "array remove before target", edits: [remove("/squad/0")], action: "restore" },
  { name: "array element replaced", edits: [replace("/squad/0", unit())], action: "squad" },
  { name: "ancestor replacement", edits: [replace("/squad", [unit()])], action: "squad" },
  {
    name: "map compaction",
    edits: [
      ...Array.from({ length: 20 }, (_, i) => add("/extra/k" + i, i)),
      ...Array.from({ length: 20 }, (_, i) => remove("/extra/k" + i)),
    ],
    action: "keep",
  },
  { name: "same shape replacement", edits: [replace(guest, unit())], action: "refresh" },
  { name: "watched field removed", edits: [remove(guest + "/x")], action: "leave" },
  { name: "watched field restored", edits: [add(guest + "/x", 5)], action: "join" },
  {
    name: "scalar to container",
    edits: [replace(guest + "/y", { items: [1, 2] })],
    action: "leave",
  },
  { name: "container to scalar", edits: [replace(guest + "/y", 8)], action: "join" },
  {
    name: "complete shape change",
    edits: [replace(guest, { kind: "ghost", spells: ["jump"] })],
    action: "leave",
  },
  { name: "dynamic to typed", edits: [replace(guest, unit())], action: "join" },
  { name: "remove and reuse ID", edits: [remove(guest), add(guest, unit())], action: "refresh" },
  { name: "despawn", edits: [remove(guest)], action: "leave" },
  { name: "prefix parent replacement", edits: [replace("/clock", { tick: 1 })], action: "prefix" },
]
