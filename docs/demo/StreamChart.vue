<script setup lang="ts">
import { computed, ref } from "vue"
import type { StreamSample } from "./stream"

const props = defineProps<{
  title: string
  unit: string
  metric: keyof StreamSample["codecs"][number]
  history: readonly StreamSample[]
  series: readonly { name: string; color: string; dash: string }[]
}>()

const width = 480
const height = 184
const plot = { left: 52, right: 463, top: 12, bottom: 150 }
const selectedUpdate = ref<number>()
const selected = computed(() => props.history.find(sample => sample.update === selectedUpdate.value))
const first = computed(() => props.history[0]?.update ?? 0)
const last = computed(() => props.history.at(-1)?.update ?? 0)
const shortNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 3 })
const fullNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 2 })

const values = computed(() => props.history.flatMap(sample =>
  sample.codecs.map(codec => codec[props.metric]).filter(value => value !== null),
))
const range = computed(() => {
  if (props.metric === "delayMs") {
    const max = Math.max(0, ...values.value)
    return max > 0 ? { min: Math.min(...values.value) * 0.9, max: max * 1.1 } : { min: 0, max: 0.04 }
  }
  const max = Math.max(4, ...values.value)
  const power = 10 ** Math.floor(Math.log10(max / 4))
  return { min: 0, max: Math.ceil(max / (4 * power)) * 4 * power }
})
const hasData = computed(() => values.value.length > 0)
const span = computed(() => range.value.max - range.value.min)
const x = (update: number) => plot.left + (update - first.value) / Math.max(1, last.value - first.value) * (plot.right - plot.left)
const y = (value: number) => plot.bottom - (value - range.value.min) / span.value * (plot.bottom - plot.top)
const yLabels = computed(() => [0, 0.25, 0.5, 0.75, 1].map(fraction => range.value.min + span.value * fraction))
const xLabels = computed(() => {
  if (first.value === last.value) return [first.value]
  const middle = Math.floor((first.value + last.value) / 2)
  return middle === first.value ? [first.value, last.value] : [first.value, middle, last.value]
})

const traces = computed(() => props.series.map((series, index) => {
  let path = ""
  let previous = false
  let endpoint: { x: number; y: number } | undefined
  for (const sample of props.history) {
    const value = sample.codecs[index]?.[props.metric]
    if (value != null) {
      endpoint = { x: x(sample.update), y: y(value) }
      path += `${previous ? "L" : "M"}${endpoint.x.toFixed(2)},${endpoint.y.toFixed(2)}`
    }
    previous = value != null
  }
  return { ...series, path, endpoint }
}))

function inspect(event: PointerEvent) {
  const bounds = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  const position = (event.clientX - bounds.left) / bounds.width * width
  const ratio = Math.min(1, Math.max(0, (position - plot.left) / (plot.right - plot.left)))
  selectedUpdate.value = Math.round(first.value + ratio * (last.value - first.value))
}

function moveSelection(direction: number) {
  const current = selected.value?.update ?? last.value
  selectedUpdate.value = Math.max(first.value, Math.min(last.value, current + direction))
}

function formatValue(value: number | null | undefined) {
  if (value == null) return "—"
  if (props.unit === "ms" && value > 0 && value < 0.01) return "< 0.01 ms"
  return `${fullNumber.format(value)} ${props.unit}`
}
</script>

<template>
  <figure class="chart">
    <figcaption>{{ title }} <span>{{ unit }}</span></figcaption>
    <svg
      :viewBox="`0 0 ${width} ${height}`"
      :aria-label="`${title} by update, in ${unit}${hasData ? '. Use arrow keys to inspect values.' : '. Waiting for the first update.'}`"
      role="img"
      :tabindex="hasData ? 0 : undefined"
      @pointermove="hasData && inspect($event)"
      @pointerleave="selectedUpdate = undefined"
      @focus="selectedUpdate = last"
      @blur="selectedUpdate = undefined"
      @keydown.left.prevent="moveSelection(-1)"
      @keydown.right.prevent="moveSelection(1)"
    >
      <g v-for="tick in yLabels" :key="tick">
        <line class="grid" :x1="plot.left" :x2="plot.right" :y1="y(tick)" :y2="y(tick)" />
        <text class="axis" :x="plot.left - 7" :y="y(tick)" text-anchor="end" dominant-baseline="middle">{{ shortNumber.format(tick) }}</text>
      </g>
      <text
        v-for="tick in xLabels"
        :key="tick"
        class="axis"
        :x="x(tick)"
        :y="plot.bottom + 22"
        :text-anchor="tick === first ? 'start' : tick === last ? 'end' : 'middle'"
      >{{ tick === 0 ? 'Snapshot' : `Update ${tick}` }}</text>
      <g v-for="line in traces" :key="line.name" :style="{ color: line.color }">
        <path class="trace" :d="line.path" :stroke-dasharray="line.dash" />
        <circle v-if="line.endpoint" class="endpoint" :cx="line.endpoint.x" :cy="line.endpoint.y" r="3" />
      </g>
      <line
        v-if="selected"
        class="cursor"
        :x1="x(selected.update)"
        :x2="x(selected.update)"
        :y1="plot.top"
        :y2="plot.bottom"
      />
      <text v-if="!hasData" class="waiting" :x="(plot.left + plot.right) / 2" y="81" text-anchor="middle">
        Waiting for the first update
      </text>
    </svg>
    <output v-if="selected" class="sample" aria-live="off">
      <strong>{{ selected.update === 0 ? 'Snapshot' : `Update ${selected.update}` }}</strong>
      <span v-for="(codec, index) in series" :key="codec.name">
        {{ codec.name }} <b>{{ formatValue(selected.codecs[index]?.[metric]) }}</b>
      </span>
    </output>
  </figure>
</template>

<style scoped>
.chart {
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  margin: 0;
  min-width: 0;
  padding: 12px 12px 5px;
  position: relative;
}
figcaption { display: flex; justify-content: space-between; gap: 8px; font-size: 14px; font-weight: 600; }
figcaption span { color: var(--vp-c-text-2); font-size: 12px; }
svg { display: block; width: 100%; }
svg:focus-visible { outline: 2px solid var(--vp-c-brand-1); outline-offset: 3px; border-radius: 4px; }
.grid, .cursor, .trace { vector-effect: non-scaling-stroke; }
.grid { stroke: var(--vp-c-divider); }
.axis, .waiting { fill: var(--vp-c-text-2); font-size: 13px; font-variant-numeric: tabular-nums; }
.trace { fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.endpoint { fill: currentColor; }
.cursor { stroke: var(--vp-c-text-2); stroke-dasharray: 4 3; }
.sample {
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  box-shadow: var(--vp-shadow-2);
  display: grid;
  font-size: 11px;
  gap: 2px;
  line-height: 1.4;
  padding: 6px 9px;
  pointer-events: none;
  position: absolute;
  right: 18px;
  top: 38px;
}
.sample span { display: flex; justify-content: space-between; gap: 12px; }
</style>
