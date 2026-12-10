// avsc (Apache Avro) schemas for the full states: schema-based binary, no deltas.
import avro from "avsc"

const user = { type: "record", name: "User", fields: [
  { name: "name", type: "string" }, { name: "status", type: "string" }, { name: "disabled", type: "boolean" }] }
const message = { type: "record", name: "Message", fields: [
  { name: "id", type: "string" }, { name: "text", type: "string" }, { name: "from", type: "string" }, { name: "date", type: "double" }] }
export const chatSchema = { type: "record", name: "ChatState", fields: [
  { name: "users", type: { type: "map", values: user } },
  { name: "messages", type: { type: "array", items: message } }] }

const item = { type: "record", name: "Item", fields: [{ name: "text", type: "string" }, { name: "done", type: "boolean" }] }
const task = { type: "record", name: "Task", fields: [
  { name: "title", type: "string" }, { name: "done", type: "boolean" }, { name: "assignee", type: "string" },
  { name: "tags", type: { type: "array", items: "string" } }, { name: "checklist", type: { type: "array", items: item } }] }
const project = { type: "record", name: "Project", fields: [{ name: "name", type: "string" }, { name: "tasks", type: { type: "array", items: task } }] }
const member = { type: "record", name: "Member", fields: [{ name: "name", type: "string" }, { name: "role", type: "string" }] }
const team = { type: "record", name: "Team", fields: [
  { name: "name", type: "string" }, { name: "members", type: { type: "map", values: member } },
  { name: "projects", type: { type: "array", items: project } }] }
export const orgSchema = { type: "record", name: "OrgState", fields: [{ name: "teams", type: { type: "map", values: team } }] }

export const avroSchemas = { chat: chatSchema, org: orgSchema }
export const avroType = (model: "chat" | "org") => avro.Type.forSchema(avroSchemas[model] as any)
