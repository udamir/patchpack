export const worldSize = 8192
export const zonesAcross = 8
export const zoneSize = worldSize / zonesAcross
export const objectsPerZone = 64
export const gameIntervalMs = 50

export type GameObject = { kind: number; x: number; y: number; hp: number }
export type Zone = { objects: Record<string, GameObject> }
export type GameWorld = { tick: number; zones: Record<string, Zone> }

const zoneId = (index: number) => `z${index}`
const objectId = (index: number) => `o${index}`
const zoneCount = zonesAcross ** 2

export function createGame(): GameWorld {
  const zones: GameWorld["zones"] = {}
  for (let zone = 0; zone < zoneCount; zone++) {
    const objects: Zone["objects"] = {}
    for (let i = 0; i < objectsPerZone; i++) {
      objects[objectId(i)] = {
        kind: i < 4 ? 1 : i < 32 ? 2 : 0,
        x: zone % zonesAcross * zoneSize + (i * 197 + zone * 49) % zoneSize,
        y: Math.floor(zone / zonesAcross) * zoneSize + (i * 113 + zone * 67) % zoneSize,
        hp: 100,
      }
    }
    zones[zoneId(zone)] = { objects }
  }
  return { tick: 0, zones }
}

export function advanceGame(world: GameWorld): GameWorld {
  const tick = world.tick + 1
  const zones = { ...world.zones }
  // Eight active zones per update. Quiet zones and stationary objects retain their state.
  for (let lane = 0; lane < 8; lane++) {
    const zone = (tick * 5 + lane * zonesAcross) % zoneCount
    const id = zoneId(zone)
    const objects = { ...zones[id]!.objects }
    delete objects[`shot${tick - 8}`]
    for (let move = 0; move < 6; move++) {
      const key = objectId((Math.floor(tick / 8) * 3 + move) % 32)
      const body = objects[key]!
      const ox = zone % zonesAcross * zoneSize
      const oy = Math.floor(zone / zonesAcross) * zoneSize
      objects[key] = {
        ...body,
        x: ox + (body.x - ox + 7 + move) % zoneSize,
        y: oy + (body.y - oy + 13 - move) % zoneSize,
        hp: move === 0 && tick % 3 === 0 ? (body.hp > 10 ? body.hp - 10 : 100) : body.hp,
      }
      if (move === 0 && lane < 2) {
        objects[`shot${tick}`] = { kind: 3, x: objects[key]!.x, y: objects[key]!.y, hp: 1 }
      }
    }
    if (lane === 0) {
      // Pickups are removed and respawn when activity returns to that zone.
      const pickup = objectId(63)
      if (objects[pickup]) delete objects[pickup]
      else objects[pickup] = {
        kind: 0,
        x: (zone % zonesAcross) * zoneSize + 512,
        y: Math.floor(zone / zonesAcross) * zoneSize + 512,
        hp: 100,
      }
    }
    zones[id] = { objects }
  }
  return { tick, zones }
}
