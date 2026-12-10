// Deterministic fixtures: states and JSON-patch streams. No randomness: every value is
// derived from a counter, so every process and every implementation sees identical data.

/** a JSON patch of the fixtures: the ops patchpack encodes (its JsonPatch), with values of the fixtures */
export type Patch =
  | { op: "add", path: string, value: any }
  | { op: "replace", path: string, value: any, oldValue?: any }
  | { op: "remove", path: string, oldValue?: any }

// ---------------------------------------------------------------- chat model

export class ChatState {
  constructor(public users: Record<string, User> = {}, public messages: Message[] = []) {}
}
export class User {
  constructor(public name = "", public status = "", public disabled = false) {}
}
export class Message {
  constructor(public id = "", public text = "", public from = "", public date = 0) {}
}

export const chatTypes = { ChatState, User, Message }

const WORDS = ["lorem", "ipsum", "dolor", "sit", "amet", "consectetur", "adipiscing", "elit", "sed", "do",
  "eiusmod", "tempor", "incididunt", "ut", "labore", "et", "dolore", "magna", "aliqua", "enim"]
const STATUSES = ["online", "away", "busy", "offline"]
const DATE0 = 1_700_000_000_000

export const text = (i: number, words = 6) => {
  const out: string[] = []
  for (let w = 0; w < words; w++) out.push(WORDS[(i * 7 + w * 3) % WORDS.length])
  return out.join(" ")
}
export const userKey = (i: number) => `u${i.toString(36).padStart(4, "0")}`
export const makeUser = (i: number) => new User(`user ${i}`, STATUSES[i % STATUSES.length], i % 7 === 0)
export const makeMessage = (i: number, users: number) =>
  new Message(`m${i}`, text(i, 4 + (i % 8)), userKey(i % users), DATE0 + i * 1000)

export const makeChat = (users: number, messages: number): ChatState => {
  const state = new ChatState()
  for (let i = 0; i < users; i++) state.users[userKey(i)] = makeUser(i)
  for (let i = 0; i < messages; i++) state.messages.push(makeMessage(i, users))
  return state
}

/** structural deep copy that keeps the chat classes (0.4.2 resolves types by constructor name, 0.5 by prototype) */
export const cloneChat = (s: ChatState): ChatState => {
  const c = new ChatState()
  for (const k of Object.keys(s.users)) { const u = s.users[k]; c.users[k] = new User(u.name, u.status, u.disabled) }
  for (const m of s.messages) c.messages.push(new Message(m.id, m.text, m.from, m.date))
  return c
}

// ---------------------------------------------------------------- deep "org" model (9 levels)

export class OrgState { constructor(public teams: Record<string, Team> = {}) {} }
export class Team { constructor(public name = "", public members: Record<string, Member> = {}, public projects: Project[] = []) {} }
export class Member { constructor(public name = "", public role = "") {} }
export class Project { constructor(public name = "", public tasks: Task[] = []) {} }
export class Task { constructor(public title = "", public done = false, public assignee = "", public tags: string[] = [], public checklist: Item[] = []) {} }
export class Item { constructor(public text = "", public done = false) {} }

export const orgTypes = { OrgState, Team, Member, Project, Task, Item }

export const makeOrg = (teams = 5, members = 5, projects = 4, tasks = 10, items = 3): OrgState => {
  const s = new OrgState()
  let n = 0
  for (let t = 0; t < teams; t++) {
    const team = new Team(`team ${t}`)
    for (let m = 0; m < members; m++) team.members[`t${t}m${m}`] = new Member(`member ${t}.${m}`, ["dev", "qa", "pm"][m % 3])
    for (let p = 0; p < projects; p++) {
      const project = new Project(`project ${t}.${p}`)
      for (let k = 0; k < tasks; k++, n++) {
        const task = new Task(text(n, 5), n % 3 === 0, `t${t}m${n % members}`, [WORDS[n % 20], WORDS[(n + 5) % 20]])
        for (let i = 0; i < items; i++) task.checklist.push(new Item(text(n + i, 3), (n + i) % 2 === 0))
        project.tasks.push(task)
      }
      team.projects.push(project)
    }
    s.teams[`t${t}`] = team
  }
  return s
}

// ---------------------------------------------------------------- state fixtures

export type ModelName = "chat" | "org"
export interface StateFixture { model: ModelName, state: any, label: string }

export const stateLabels: Record<string, string> = {
  tiny: "chat, 10 users / 100 messages",
  small: "chat, 50 users / 1 000 messages",
  large: "chat, 100 users / 10 000 messages",
  deep: "org tree, 9 levels: 5 teams × 4 projects × 10 tasks × 3 checklist items",
}

export const stateFixtures: Record<string, () => StateFixture> = {
  tiny: () => ({ model: "chat", state: makeChat(10, 100), label: "chat, 10 users / 100 messages" }),
  small: () => ({ model: "chat", state: makeChat(50, 1000), label: "chat, 50 users / 1 000 messages" }),
  large: () => ({ model: "chat", state: makeChat(100, 10000), label: "chat, 100 users / 10 000 messages" }),
  deep: () => ({ model: "org", state: makeOrg(), label: "org tree, 9 levels: 5 teams x 4 projects x 10 tasks x 3 items" }),
}

// ---------------------------------------------------------------- patch streams

const plainCopy = (v: any) => v === undefined ? undefined : JSON.parse(JSON.stringify(v))

/**
 * Generates a stream of JSON patches against `state` (mutating it to the final state).
 * kind "mixed": add/replace/remove on map, array, typed objects and primitives.
 * kind "primitive": only replaces of primitive props (the typical per-tick update).
 */
export const makeChatStream = (state: ChatState, count: number, kind: "mixed" | "primitive", withOld: boolean): Patch[] => {
  const patches: Patch[] = []
  let nextUser = 100000
  let nextMsg = 100000
  const userCount = () => Object.keys(state.users).length

  const replace = (path: string, get: () => any, set: (v: any) => void, value: any) => {
    const p: Patch = { op: "replace", path, value }
    if (withOld) p.oldValue = plainCopy(get())
    set(value)
    patches.push(p)
  }

  for (let i = 0; patches.length < count; i++) {
    const slot = kind === "primitive" ? [0, 6, 9][i % 3] : i % 20
    const keys = Object.keys(state.users)
    const ui = (i * 31) % keys.length
    const uk = keys[ui]
    const mi = (i * 37) % state.messages.length
    if (slot <= 5) {
      const m = state.messages[mi]
      replace(`/messages/${mi}/text`, () => m.text, (v) => m.text = v, text(i + 11, 5))
    } else if (slot <= 8) {
      const u = state.users[uk]
      replace(`/users/${uk}/status`, () => u.status, (v) => u.status = v, STATUSES[(i + 1) % 4])
    } else if (slot === 9) {
      const u = state.users[uk]
      replace(`/users/${uk}/disabled`, () => u.disabled, (v) => u.disabled = v, !u.disabled)
    } else if (slot <= 12) {
      const m = makeMessage(nextMsg++, 50)
      patches.push({ op: "add", path: `/messages/${state.messages.length}`, value: m })
      state.messages.push(new Message(m.id, m.text, m.from, m.date))
    } else if (slot === 13) {
      const last = state.messages.length - 1
      const p: Patch = { op: "remove", path: `/messages/${last}` }
      if (withOld) p.oldValue = plainCopy(state.messages[last])
      state.messages.pop()
      patches.push(p)
    } else if (slot <= 15) {
      const k = userKey(nextUser)
      const u = makeUser(nextUser++)
      patches.push({ op: "add", path: `/users/${k}`, value: u })
      state.users[k] = new User(u.name, u.status, u.disabled)
    } else if (slot === 16) {
      if (userCount() < 10) continue
      const p: Patch = { op: "remove", path: `/users/${uk}` }
      if (withOld) p.oldValue = plainCopy(state.users[uk])
      delete state.users[uk]
      patches.push(p)
    } else if (slot === 17) {
      const u = makeUser(i + 3)
      replace(`/users/${uk}`, () => state.users[uk], (v) => state.users[uk] = new User(v.name, v.status, v.disabled), u)
    } else if (slot === 18) {
      const m = makeMessage(nextMsg++, 50)
      replace(`/messages/${mi}`, () => state.messages[mi], (v) => state.messages[mi] = new Message(v.id, v.text, v.from, v.date), m)
    } else {
      const m = state.messages[mi]
      replace(`/messages/${mi}/from`, () => m.from, (v) => m.from = v, userKey(i % 50))
    }
  }
  return patches
}

/** Probe patches used only by the parity gate: they touch nodes after the stream, which exposes a schema that drifted. */
export const makeChatProbes = (state: ChatState): Patch[] => {
  const keys = Object.keys(state.users)
  const probes: Patch[] = []
  for (const f of [0, 0.5, 0.99]) {
    const mi = Math.floor((state.messages.length - 1) * f)
    probes.push({ op: "replace", path: `/messages/${mi}/text`, value: `probe ${mi}` })
    state.messages[mi].text = `probe ${mi}`
    const uk = keys[Math.floor((keys.length - 1) * f)]
    probes.push({ op: "replace", path: `/users/${uk}/status`, value: `probe ${uk}` })
    state.users[uk].status = `probe ${uk}`
  }
  return probes
}

// ---------------------------------------------------------------- scaling ops (state of n users + n messages)

export type ScaleOp = "replace-text" | "push" | "remove-mid" | "remove-user" | "replace-status"
export const SCALE_OPS: ScaleOp[] = ["replace-text", "push", "remove-mid", "remove-user", "replace-status"]
export const SCALE_SIZES = [100, 1000, 10000]
export const SCALE_BATCH = 50

export const scaleOpLabel: Record<ScaleOp, string> = {
  "replace-text": "replace /messages/<mid>/text (array child lookup)",
  "push": "add /messages/<n> (array append)",
  "remove-mid": "remove /messages/<mid> (array remove, indices shift)",
  "remove-user": "remove /users/<mid key> (map remove)",
  "replace-status": "replace /users/<mid key>/status (map child lookup)",
}

/** K patches of one kind against a chat state of n users and n messages; mutates `state` to the final state */
export const makeScalePatches = (state: ChatState, op: ScaleOp, k = SCALE_BATCH): Patch[] => {
  const out: Patch[] = []
  const n = state.messages.length
  const keys = Object.keys(state.users)
  const mid = n >> 1
  for (let j = 0; j < k; j++) {
    switch (op) {
      case "replace-text": {
        const i = mid + j
        out.push({ op: "replace", path: `/messages/${i}/text`, value: `edited ${j}` })
        state.messages[i].text = `edited ${j}`
        break
      }
      case "push": {
        const m = makeMessage(n + j, keys.length)
        out.push({ op: "add", path: `/messages/${state.messages.length}`, value: m })
        state.messages.push(new Message(m.id, m.text, m.from, m.date))
        break
      }
      case "remove-mid":
        out.push({ op: "remove", path: `/messages/${mid}` })
        state.messages.splice(mid, 1)
        break
      case "remove-user": {
        const key = keys[(keys.length >> 1) + j]
        out.push({ op: "remove", path: `/users/${key}` })
        delete state.users[key]
        break
      }
      case "replace-status": {
        const key = keys[(keys.length >> 1) + j]
        out.push({ op: "replace", path: `/users/${key}/status`, value: `status ${j}` })
        state.users[key].status = `status ${j}`
        break
      }
    }
  }
  return out
}
