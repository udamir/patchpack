import { ArraySchema, Decoder, Encoder, MapSchema, Schema, type } from "@colyseus/schema"
import { unescapeKey } from "../../src/schema/pointer"
import type { Document, JsonValue, Transport } from "./stream"

const kinds = { null: 0, boolean: 1, number: 2, string: 3, array: 4, map: 5 } as const
type Kind = typeof kinds[keyof typeof kinds]

class Node extends Schema {
  declare kind: Kind
  declare flag: boolean
  declare numeric: number
  declare text: string
  declare items: ArraySchema<Node> | undefined
  declare entries: MapSchema<Node> | undefined
}

type("uint8")(Node.prototype, "kind")
type("boolean")(Node.prototype, "flag")
type("float64")(Node.prototype, "numeric")
type("string")(Node.prototype, "text")
type({ array: Node })(Node.prototype, "items")
type({ map: Node })(Node.prototype, "entries")

function encodeNode(value: JsonValue, previous?: Node): Node {
  if (value === null && previous?.kind === kinds.null) return previous
  if (typeof value === "boolean" && previous?.kind === kinds.boolean) {
    previous.flag = value
    return previous
  }
  if (typeof value === "number" && previous?.kind === kinds.number) {
    previous.numeric = value
    return previous
  }
  if (typeof value === "string" && previous?.kind === kinds.string) {
    previous.text = value
    return previous
  }

  const node = new Node()
  if (value === null) {
    node.kind = kinds.null
  } else if (typeof value === "boolean") {
    node.kind = kinds.boolean
    node.flag = value
  } else if (typeof value === "number") {
    node.kind = kinds.number
    node.numeric = value
  } else if (typeof value === "string") {
    node.kind = kinds.string
    node.text = value
  } else if (Array.isArray(value)) {
    node.kind = kinds.array
    node.items = new ArraySchema<Node>()
    for (const item of value) node.items.push(encodeNode(item))
  } else {
    node.kind = kinds.map
    node.entries = new MapSchema<Node>()
    for (const [key, child] of Object.entries(value)) node.entries.set(key, encodeNode(child))
  }
  return node
}

function decodeNode(node: Node): JsonValue {
  switch (node.kind) {
    case kinds.null: return null
    case kinds.boolean: return node.flag
    case kinds.number: return node.numeric
    case kinds.string: return node.text
    case kinds.array: return Array.from(node.items!, decodeNode)
    case kinds.map: return Object.fromEntries(Array.from(node.entries!, ([key, child]) => [key, decodeNode(child)]))
  }
}

function childAt(node: Node, key: string): Node | undefined {
  return node.items ? node.items[Number(key)] : node.entries?.get(key)
}

export function createYamlTransport(): Transport {
  let encoder: Encoder<Node>
  return {
    name: "Colyseus Schema",
    snapshot(document) {
      encoder = new Encoder(encodeNode(document))
      const bytes = encoder.encodeAll().slice()
      encoder.discardChanges()
      return bytes
    },
    connect(bytes) {
      const root = new Node()
      const decoder = new Decoder(root)
      decoder.decode(bytes)
      return {
        get state() { return decodeNode(root) as Document },
        apply: frame => decoder.decode(frame),
      }
    },
    encode(patches) {
      for (const patch of patches) {
        const path = patch.path.slice(1).split("/").map(segment => unescapeKey(segment)!)
        const key = path.pop()!
        let parent = encoder.state
        for (const segment of path) {
          const child = childAt(parent, segment)
          if (!child) throw new Error(`Missing YAML node at ${patch.path}`)
          parent = child
        }
        const items = parent.items
        if (items) {
          const index = Number(key)
          if (patch.op === "add") items.push(encodeNode(patch.value as JsonValue))
          else if (patch.op === "remove") items.splice(index, 1)
          else {
            const previous = items[index]
            const replacement = encodeNode(patch.value as JsonValue, previous)
            if (replacement !== previous) items[index] = replacement
          }
        } else {
          const entries = parent.entries!
          if (patch.op === "remove") entries.delete(key)
          else {
            const previous = entries.get(key)
            const replacement = encodeNode(patch.value as JsonValue, previous)
            if (replacement !== previous) entries.set(key, replacement)
          }
        }
      }
      const bytes = encoder.encode().slice()
      encoder.discardChanges()
      return bytes
    },
  }
}
