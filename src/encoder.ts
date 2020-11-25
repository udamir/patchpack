import { check, ISchemaNode, MAP_NODE, ARRAY_NODE, IReversibleJsonPatch } from "./common"
import { IEncodeContext, Encoder } from "./mxpack/encode"
import { Schema } from "./schema"

interface INodeContext {
  parent?: ISchemaNode
  key?: number | string
  index?: number
  updateSchema?: boolean
  schema?: Schema
}

interface INodeEncoderContext extends IEncodeContext, INodeContext {}

export class NodeEncoder extends Encoder<INodeEncoderContext> {

  public encodeArrayHeader (bytes: number[], length: number) {
    let size: number
    if (length < 0x10) { // fixarray
      bytes.push(length | 0x90)
      size = 1
    } else if (length < 0x10000) { // array 16
      bytes.push(0xdc, length >> 8, length)
      size = 3
    } else if (length < 0x100000000) { // array 32
      bytes.push(0xdd, length >> 24, length >> 16, length >> 8, length)
      size = 5
    } else {
      throw new Error("Array too large")
    }
    return size
  }

  protected encodeArray(value: any[], context: INodeEncoderContext): number {
    const { schema, parent, key = "", index = -1, updateSchema = true, bytes } = context

    if (!schema) {
      return super.encodeArray(value, context)
    }

    // get child node
    let node = parent ? schema.getChildNode(parent, key)! : schema.root

    if (!node && updateSchema) {
      // create schema node
      node = node || schema.createNode(schema.nextId, parent, ARRAY_NODE, key, index)
    }

    check(!node, `Cannot encode value - wrong schema`)

    let size = this.encodeArrayHeader(bytes, value.length + 2)

    // set encoded node type and id
    size += this.encodeNumber(ARRAY_NODE, context)
    size += this.encodeNumber(node.id, context)

    // set encoded node items
    for(let i = 0; i < value.length; i++) {
      size += this.encodeAny(value[i], { ...context, parent: node, key: i, index: i })
    }

    return size
  }

  protected encodeMap(value: any, context: INodeEncoderContext): number {
    const { schema, parent, key = "", index = -1, updateSchema = true, bytes } = context

    if (!schema) {
      return super.encodeMap(value, context)
    }

    // check value type
    const type = schema.findType(value) || MAP_NODE

    // get child node
    let node = parent ? schema.getChildNode(parent, key)! : schema.root

    if (!node && updateSchema) {
      // create schema node
      node = updateSchema && schema.createNode(schema.nextId, parent, type, key, index)
    }
    check(!node, `Cannot encode value - node not found on path: ${schema.getNodePath(parent, key)}`)

    const keys = Object.keys(value)
    let size = this.encodeArrayHeader(bytes, keys.length * (type === MAP_NODE ? 2 : 1) + 2)

    // set encoded node type and id
    size += this.encodeNumber(type !== MAP_NODE ? type.index : MAP_NODE, context)
    size += this.encodeNumber(node.id, context)

    if (type !== MAP_NODE) {
      // set encoded props
      keys.forEach((k) => {
        size += this.encodeAny(value[k], { ...context, parent: node, key: k, index: type.props.indexOf(k) })
      })
    } else {
      // set map items
      keys.forEach((k, i) => {
        size += this.encodeString(k, context)
        size += this.encodeAny(value[k], { ...context, parent: node, key: k, index: i })
      })
    }

    return size
  }

  public encodeAny(value: any, context: INodeEncoderContext): number {

    const { parent, key = "", updateSchema = true } = context

    // add key to map schema keys
    if (parent && parent.type === MAP_NODE && updateSchema) {
      parent.keys!.push(key as string)
    }

    return super.encodeAny(value, context)
  }

  public encodeState(state: any, schema: Schema, includeTypes = true, updateSchema = true): Buffer {
    const bytes: number[] = []
    const defers: any[] = []
    const context = { schema, key: "", index: -1, updateSchema, bytes, defers }

    let size = this.encodeArrayHeader(bytes, includeTypes ? 2 : 1)

    // encode root node and schema
    size += this.encodeAny(state, context)

    if (includeTypes) {
      size += this.encodeArrayHeader(bytes, schema.types.length)
      for(const type of schema.types) {
        size += this.encodeArrayHeader(bytes, type.length)
        for(const prop of type) {
          size += this.encodeString(prop, context)
        }
      }
    }

    // return packed snapshot
    return this.buildBuffer(bytes, defers, size)
  }

  public encodePatch(patch: IReversibleJsonPatch, context: INodeContext ) {
    const { schema, parent, key, index, updateSchema } = context

    const op = ["add", "replace", "remove"].indexOf(patch.op) as any

    const bytes: number[] = []
    const defers: any[] = []

    const ctx: INodeEncoderContext = { ...context, bytes, defers }

    const length = 3 + (op !== 2 ? 1 : 0) + (op !== 0 && "oldValue" in patch ? 1 : 0)

    let size = this.encodeArrayHeader(bytes, length)

    // encode op, parentId and index
    size += this.encodeNumber(op, ctx)
    size += this.encodeNumber(parent!.id, ctx)
    size += this.encodeNumber(index!, ctx)

    const node = schema!.getChildNode(parent!, key!)
    if (patch.op !== "remove") {
      if (node && updateSchema) {
        schema!.deleteNode(node)
      }

      if (parent!.type === MAP_NODE && patch.op === "add") {
        size += this.encodeArrayHeader(bytes, 2)
        size += typeof key === "string" ? this.encodeString(key, ctx) : this.encodeNumber(key!, ctx)
      }

      size += this.encodeAny(patch.value, ctx)
    }

    if (patch.op !== "add" && "oldValue" in patch) {
      size += this.encodeAny(patch.oldValue, ctx)
    }

    // delete node if remove operation
    if (patch.op === "remove" && node && updateSchema) {
      schema!.deleteNode(node)
    }

    return this.buildBuffer(bytes, defers, size)
  }
}
