import { Decoder, Encoder, schema, t, type SchemaType } from "@colyseus/schema"
import type { GameObject, GameWorld } from "./game"
import type { Transport } from "./stream"

const Entity = schema({ kind: t.uint8(), x: t.uint16(), y: t.uint16(), hp: t.uint8() }, "GameEntity")
const Sector = schema({ objects: t.map(Entity) }, "GameSector")
const World = schema({ tick: t.uint32().default(0), zones: t.map(Sector) }, "GameWorld")
type WorldState = SchemaType<typeof World>

export function createGameTransport(): Transport {
  let encoder: Encoder<WorldState>
  return {
    name: "Colyseus Schema",
    snapshot(document) {
      const world = document as GameWorld
      const state = new World()
      state.tick = world.tick
      for (const [zoneId, zone] of Object.entries(world.zones)) {
        const sector = new Sector()
        for (const [key, object] of Object.entries(zone.objects)) sector.objects.set(key, new Entity(object))
        state.zones.set(zoneId, sector)
      }
      encoder = new Encoder(state)
      encoder.sharedBuffer = new Uint8Array(256 * 1024)
      const bytes = encoder.encodeAll().slice()
      encoder.discardChanges()
      return bytes
    },
    connect(bytes) {
      const state = new World()
      const decoder = new Decoder(state)
      decoder.decode(bytes)
      return {
        get state() { return state.toJSON() as GameWorld },
        apply: frame => decoder.decode(frame),
      }
    },
    encode(patches) {
      for (const patch of patches) {
        if (patch.path === "/tick") {
          if (patch.op !== "remove") encoder.state.tick = patch.value as number
          continue
        }
        // The game generates fixed field names and alphanumeric zone and object IDs.
        const [, , zone, , key, field] = patch.path.split("/")
        const objects = encoder.state.zones.get(zone!)!.objects
        if (field && patch.op === "replace") {
          objects.get(key!)![field as keyof GameObject] = patch.value as number
        } else if (patch.op === "add") {
          objects.set(key!, new Entity(patch.value as GameObject))
        } else if (patch.op === "remove") {
          objects.delete(key!)
        } else {
          throw new Error(`Unsupported game change at ${patch.path}`)
        }
      }
      const bytes = encoder.encode().slice()
      encoder.discardChanges()
      return bytes
    },
  }
}
