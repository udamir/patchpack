// @colyseus/schema models of the same chat and org states, with the classic @type decorators.
import { Schema, type, ArraySchema, MapSchema, Encoder, Decoder } from "@colyseus/schema"
import type { Patch } from "./model.ts"

export class CUser extends Schema {
  @type("string") name!: string
  @type("string") status!: string
  @type("boolean") disabled!: boolean
}
export class CMessage extends Schema {
  @type("string") id!: string
  @type("string") text!: string
  @type("string") from!: string
  @type("number") date!: number
}
export class CChat extends Schema {
  @type({ map: CUser }) users = new MapSchema<CUser>()
  @type([CMessage]) messages = new ArraySchema<CMessage>()
}

export class CMember extends Schema {
  @type("string") name!: string
  @type("string") role!: string
}
export class CItem extends Schema {
  @type("string") text!: string
  @type("boolean") done!: boolean
}
export class CTask extends Schema {
  @type("string") title!: string
  @type("boolean") done!: boolean
  @type("string") assignee!: string
  @type(["string"]) tags = new ArraySchema<string>()
  @type([CItem]) checklist = new ArraySchema<CItem>()
}
export class CProject extends Schema {
  @type("string") name!: string
  @type([CTask]) tasks = new ArraySchema<CTask>()
}
export class CTeam extends Schema {
  @type("string") name!: string
  @type({ map: CMember }) members = new MapSchema<CMember>()
  @type([CProject]) projects = new ArraySchema<CProject>()
}
export class COrg extends Schema {
  @type({ map: CTeam }) teams = new MapSchema<CTeam>()
}

// large states exceed the 8 KB default; avoid the resize-and-warn path (users are told to raise it)
Encoder.BUFFER_SIZE = 2 * 1024 * 1024

const assign = <T extends Schema>(target: T, src: any): T => {
  for (const k of Object.keys(src)) (target as any)[k] = src[k]
  return target
}

export const cUser = (u: any) => assign(new CUser(), u)
export const cMessage = (m: any) => assign(new CMessage(), m)

export const toColyseusChat = (s: any): CChat => {
  const c = new CChat()
  for (const k of Object.keys(s.users)) c.users.set(k, cUser(s.users[k]))
  for (const m of s.messages) c.messages.push(cMessage(m))
  return c
}

export const toColyseusOrg = (s: any): COrg => {
  const c = new COrg()
  for (const tk of Object.keys(s.teams)) {
    const t = s.teams[tk]
    const team = new CTeam()
    team.name = t.name
    for (const mk of Object.keys(t.members)) team.members.set(mk, assign(new CMember(), t.members[mk]))
    for (const p of t.projects) {
      const project = new CProject()
      project.name = p.name
      for (const task of p.tasks) {
        const ct = new CTask()
        ct.title = task.title; ct.done = task.done; ct.assignee = task.assignee
        for (const tag of task.tags) ct.tags.push(tag)
        for (const it of task.checklist) ct.checklist.push(assign(new CItem(), it))
        project.tasks.push(ct)
      }
      team.projects.push(project)
    }
    c.teams.set(tk, team)
  }
  return c
}

export const colyseusFactory = { chat: { to: toColyseusChat, empty: () => new CChat() }, org: { to: toColyseusOrg, empty: () => new COrg() } }

/** Applies a chat JSON patch as the equivalent mutation of the colyseus state */
export const applyChatPatch = (state: CChat, p: Patch) => {
  const seg = p.path.split("/")
  const coll = seg[1]
  const key = seg[2]
  if (coll === "users") {
    if (seg.length === 3) {
      if (p.op === "remove") state.users.delete(key)
      else state.users.set(key, cUser(p.value))
    } else {
      // a prop's replace (a remove has no value: undefined, as before)
      (state.users.get(key) as any)[seg[3]] = (p as { value?: unknown }).value
    }
  } else {
    const i = +key
    if (seg.length === 3) {
      if (p.op === "remove") {
        if (i === state.messages.length - 1) state.messages.pop()
        else state.messages.splice(i, 1)
      } else if (p.op === "add") {
        if (i === state.messages.length) state.messages.push(cMessage(p.value))
        else state.messages.splice(i, 0, cMessage(p.value))
      } else {
        state.messages[i] = cMessage(p.value)
      }
    } else {
      (state.messages[i] as any)[seg[3]] = (p as { value?: unknown }).value
    }
  }
}

export { Encoder, Decoder }
