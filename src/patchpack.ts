import { check, IReversibleJsonPatch, ISchemaNode, MAP_NODE, ARRAY_NODE, TSchemaPatch, Type } from "./common"
import { NodeEncoder } from "./encoder"
import * as mxpack from "./mxpack"
import { Decoder } from "./mxpack"
import { Schema } from "./schema"

interface INodeDecodeContext {
  parent?: ISchemaNode
  key: number | string
  index: number
  updateSchema?: boolean
}

export class PatchPack {
  public schema!: Schema
  public encoder: NodeEncoder

  constructor (types?: { [type: string]: string[] | Type<any> }) {
    this.schema = new Schema(types || {})
    this.encoder = new NodeEncoder()
  }

  public encodeState(state: any, includeTypes = true, updateSchema = true): Buffer {
    return this.encoder.encodeState(state, this.schema, includeTypes, updateSchema)
  }

  public decodeState(buffer: Buffer) {
    const [encodedNode, types] = mxpack.decode(buffer)

    // apply schema types
    this.schema.init(types)

    // decode snapshot
    return this.decodeNode(encodedNode, { key: "", index: -1 })
  }

  private decodeNode (encoded: any, context: INodeDecodeContext): any {
    // check if encoded primitive value
    if (!encoded || !Array.isArray(encoded)) { return encoded }

    const { parent, key, index } = context
    const [ type, id, ...data ] = encoded

    const schemaType = this.schema.getType(type)!
    check(!schemaType, `Cannot decode state - unknown type: ${type}`)

    // create schema node
    const node = this.schema.createNode(id, parent, schemaType, key, index)

    const result = {} as any

    if (schemaType === ARRAY_NODE) {
      return data.map((item: any, i: number) => {
        return this.decodeNode(item, { parent: node, index: i, key: i })
      })
    } else if (schemaType === MAP_NODE) {
      // decode map items
      for (let i = 0; i < data.length; i += 2) {
        const childIndex = node.keys!.push(data[i]) - 1

        const value = this.decodeNode(data[i+1], { parent: node, key: data[i], index: childIndex })

        if (value !== undefined) {
          result[data[i]] = value
        }
      }
    } else {
      // decode type props
      for (let i = 0; i < schemaType.props.length; i++) {
        const prop = schemaType.props[i]

        const value = this.decodeNode(data[i], { parent: node, key: prop, index: i })

        if (value !== undefined) {
          result[prop] = value
        }
      }
    }
    return result
  }

  public encodePatch(patch: IReversibleJsonPatch, updateSchema = true): Buffer {
    const path = patch.path[0] === "/" ? patch.path.slice(1) : patch.path
    const pathArr = path.split("/").reverse()
    const key = pathArr.splice(0,1)[0]

    let parent: ISchemaNode = this.schema.root!
    check (!parent,`Cannot encode patch, you need to build schema first!`)

    while (pathArr.length) {
      parent = this.schema.getChildNode(parent, pathArr.pop()!)!
      check(!parent, `Cannot add new node - wrong path: ${patch.path}`)
    }

    const index = this.schema.getChildIndex(parent!, key)

    return this.encoder.encodePatch(patch, { schema: this.schema, parent, key, index, updateSchema })
  }

  public decodePatch (buffer: Buffer): IReversibleJsonPatch {

    // encode patch
    const encodedPatch = mxpack.decode<TSchemaPatch>(buffer)

    const [opIndex, nodeId, propIndex, ...values] = encodedPatch

    const parent = this.schema.getNode(nodeId)!
    check (!parent, `Cannot decode patch - schema for node with id ${nodeId} not found`)

    const patch: any = { op: ["add", "replace", "remove"][opIndex], path: '' }

    let key = this.schema.getChildName(parent, propIndex)
    const node = this.schema.getChildNode(parent, key)

    if (values.length && patch.op !== "remove") {

      // revome old node
      if (node) {
        this.schema.deleteNode(node)
      }

      // decode value
      const value = values.reverse().pop()
      if (parent.type === MAP_NODE && patch.op === "add") {
        key = value[0]
        patch.value = this.decodeNode(value[1], { parent, key, index: propIndex })
      } else {
        patch.value = this.decodeNode(value, { parent, key, index: propIndex })
      }
    }

    if (values.length && patch.op !== "add") {
      patch.oldValue = this.decodeNode(values.pop(), { parent, key, index: propIndex })
    }

    if (node && patch.op === "remove") {
      this.schema.deleteNode(node)
    }

    patch.path = this.schema.getNodePath(parent, key)

    if (values.length) {
      throw new Error(`Unhandled params: ${values.toString()}`)
    }

    return patch
  }

  public encode(value: any): Buffer {
    return this.encoder.encode(value)
  }

  public decode<T = any>(buffer: Buffer): T {
    const decoder = new Decoder(buffer)
    const value = decoder.parse()
    if (decoder.offset !== buffer.length) {
      throw new Error((buffer.length - decoder.offset) + ' trailing bytes')
    }
    return value
  }
}
