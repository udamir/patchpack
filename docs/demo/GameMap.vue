<script setup lang="ts">
import { computed, useTemplateRef, watch } from "vue"
import { worldSize, zonesAcross, type GameWorld } from "./game"

const props = defineProps<{ world: GameWorld; title: string }>()
const canvas = useTemplateRef<HTMLCanvasElement>("map")
const summary = computed(() => {
  const count = Object.values(props.world.zones).reduce((total, zone) => total + Object.keys(zone.objects).length, 0)
  return `${count.toLocaleString()} objects · update ${props.world.tick}`
})

watch([() => props.world, canvas], ([world, view]) => {
  const ctx = view?.getContext("2d")
  if (!view || !ctx) return
  const { width, height } = view
  ctx.fillStyle = "#122126"
  ctx.fillRect(0, 0, width, height)
  ctx.strokeStyle = "#28434a"
  ctx.beginPath()
  for (let index = 1; index < zonesAcross; index++) {
    const x = width * index / zonesAcross
    const y = height * index / zonesAcross
    ctx.moveTo(x, 0)
    ctx.lineTo(x, height)
    ctx.moveTo(0, y)
    ctx.lineTo(width, y)
  }
  ctx.stroke()

  const colors = ["#4b6269", "#63efba", "#60b8fc", "#fdc374"]
  for (const zone of Object.values(world.zones)) {
    for (const object of Object.values(zone.objects)) {
      const size = object.kind === 0 ? 1 : object.kind === 2 ? 2 : 3
      ctx.fillStyle = colors[object.kind] ?? colors[0]!
      ctx.fillRect(object.x / worldSize * width, object.y / worldSize * height, size, size)
    }
  }
}, { flush: "post", immediate: true })
</script>

<template>
  <figure>
    <canvas ref="map" width="640" height="420" role="img" :aria-label="title" />
    <figcaption>{{ summary }}</figcaption>
  </figure>
</template>

<style scoped>
figure { display: grid; grid-template-rows: minmax(0, 1fr) 24px; height: 100%; margin: 0; min-width: 0; }
canvas { display: block; width: 100%; height: 100%; border-radius: 8px; }
figcaption { color: var(--vp-c-text-2); font-size: 13px; margin-top: 4px; }
</style>
