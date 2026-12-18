import type { Document } from "./stream"

type World = {
  player: { x: number; health: number }
  inventory: Record<string, number>
  enemies: Record<string, { x: number; health: number }>
}

const loot = ["shield", "potion", "rope"]
const positions = [4, 5, 6, 7, 8, 7, 6, 5]

export function createScenario() {
  let location: string | number | undefined
  let previous: World | undefined
  let step = 0

  return (source: Document): Document => {
    const array = Array.isArray(source)
    let world: World
    if (location === undefined || JSON.stringify(Object.getOwnPropertyDescriptor(source, location)?.value) !== JSON.stringify(previous)) {
      if (array) location = source.length
      else {
        location = "live"
        for (let suffix = 2; Object.hasOwn(source, location); suffix++) location = `live${suffix}`
      }
      world = { player: { x: 4, health: 100 }, inventory: { torch: 1 }, enemies: {} }
      step = 0
    } else {
      world = structuredClone(previous!)
      const { player, inventory, enemies } = world
      const trip = Math.floor(step / 6)
      const item = loot[trip % loot.length]!
      switch (step % 6) {
        case 0: player.x = positions[(trip + 1) % positions.length]!; break
        case 1: enemies["scout"] = { x: 9, health: 18 }; break
        case 2: player.health = player.health === 100 ? 94 : 100; break
        case 3: inventory[item] = 1; break
        case 4: delete enemies["scout"]; break
        case 5: delete inventory[item]; break
      }
      step++
    }
    previous = world
    if (array) {
      const next = source.slice()
      next[location as number] = world
      return next
    }
    return { ...source, [location]: world }
  }
}
