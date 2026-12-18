<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, triggerRef } from "vue"
import { stringify } from "yaml"
import { createScenario } from "./scenario"
import { advanceGame, createGame, gameIntervalMs, type GameWorld } from "./game"
import { createGameTransport } from "./game-colyseus"
import { createYamlTransport } from "./yaml-colyseus"
import { compareGame, comparisonRates, comparisonUpdates } from "./game-comparison"
import GameMap from "./GameMap.vue"
import { parseYaml, startStream } from "./stream"
import StreamChart from "./StreamChart.vue"

const props = defineProps<{ game?: boolean }>()

const example = `room: north-gate
rules:
  maxPlayers: 8
  friendlyFire: false
`
const source = ref(example)
const stream = shallowRef(openStream())
const playing = ref(false)
const pace = ref(props.game ? gameIntervalMs : 500)
const trafficDelay = ref(props.game ? 40 : 25)
const bandwidth = ref(props.game ? 2000 : 1000)
const error = ref("")
const selectedCodec = ref("Colyseus Schema")
let scenario = createScenario()
let comparisonAbort: AbortController | undefined
const comparing = ref(false)
const comparison = shallowRef<{ delay: number; rows: Awaited<ReturnType<typeof compareGame>> }>()
const comparisonError = ref("")
let timer: ReturnType<typeof setInterval> | undefined

const competitors = computed(() => stream.value.rows.filter(row => row.name !== "PatchPack"))
const patchPackPayload = computed(() => payloadFor("PatchPack"))
const comparisonPayload = computed(() => payloadFor(selectedCodec.value))
const patchPackValue = computed(() => hex(patchPackPayload.value))
const comparisonValue = computed(() => hex(comparisonPayload.value))
const latestPatches = computed(() => stream.value.patches)
const patchValue = computed(() => stringify(latestPatches.value))
const available = computed(() => stream.value.rows.filter(row => row.receiver && !row.error).length)
const series = stream.value.rows.map(({ name }, index) => ({
  name,
  color: `var(--series-${index})`,
  dash: ["none", "2 2 5 2", "7 3", "2 3", "7 3 2 3"][index]!,
}))

function openStream() {
  return props.game
    ? startStream(createGame(), refresh, [createGameTransport()])
    : startStream(parseYaml(source.value), refresh, [createYamlTransport()])
}

function refresh() {
  triggerRef(stream)
}

function payloadFor(name: string) {
  const current = stream.value
  const row = current.rows.find(codec => codec.name === name)
  return current.updates ? row?.latest : row?.snapshot
}

function pause() {
  clearInterval(timer)
  timer = undefined
  playing.value = false
}

function sendEdit(event: Event) {
  const startedAt = performance.now()
  source.value = (event.target as HTMLTextAreaElement).value
  try {
    stream.value.send(parseYaml(source.value), { delayMs: trafficDelay.value, bandwidthKbps: bandwidth.value, startedAt })
    refresh()
    error.value = ""
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  }
}

function sendSimulatedChange() {
  const startedAt = performance.now()
  const next = props.game ? advanceGame(stream.value.document as GameWorld) : scenario(stream.value.document)
  stream.value.send(next, { delayMs: trafficDelay.value, bandwidthKbps: bandwidth.value, startedAt })
  if (!props.game) source.value = stringify(next)
  refresh()
}

function startTimer() {
  clearInterval(timer)
  timer = setInterval(sendSimulatedChange, Number(pace.value))
}

function togglePlayback() {
  if (playing.value) {
    pause()
  } else {
    playing.value = true
    sendSimulatedChange()
    startTimer()
  }
}

function restart() {
  pause()
  try {
    const next = openStream()
    stream.value.dispose()
    stream.value = next
    scenario = createScenario()
    error.value = ""
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  }
}

async function runComparison() {
  pause()
  const abort = new AbortController()
  comparisonAbort = abort
  const delay = trafficDelay.value
  comparing.value = true
  comparisonError.value = ""
  try {
    comparison.value = { delay, rows: await compareGame(delay, abort.signal) }
  } catch (reason) {
    if (!abort.signal.aborted) comparisonError.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    comparing.value = false
  }
}

const size = (bytes: number) => bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes.toFixed(1)} B`
const timing = (ms: number) => `${ms.toFixed(2)} ms`
function hex(bytes: Uint8Array | undefined) {
  if (!bytes) return "No payload available"
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(" ")
}

onBeforeUnmount(() => {
  pause()
  stream.value.dispose()
  comparisonAbort?.abort()
})
</script>

<template>
  <div class="playground">
    <div class="actions stream-actions">
      <button type="button" class="primary play-button" :disabled="comparing || (!playing && !!error)" @click="togglePlayback">
        {{ playing ? 'Pause' : 'Play' }}
      </button>
      <button type="button" :disabled="comparing || playing || !!error" @click="sendSimulatedChange">Send one change</button>
      <button type="button" @click="restart">Restart stream</button>
      <label class="pace">
        Playback speed
        <select v-model.number="pace" @change="playing && startTimer()">
          <option :value="1000">1 change/s</option>
          <option :value="500">2 changes/s</option>
          <option :value="250">4 changes/s</option>
          <option :value="100">10 changes/s</option>
          <option v-if="game" :value="50">20 changes/s</option>
        </select>
      </label>
      <label class="pace">
        Traffic delay
        <select v-model.number="trafficDelay">
          <option v-for="ms in [0, 25, 40, 50, 100, 250, 500, 1000, 2000]" :key="ms" :value="ms">{{ ms }} ms</option>
        </select>
      </label>
      <label class="pace">
        Payload bandwidth
        <select v-model.number="bandwidth">
          <option :value="0">Unlimited</option>
          <option v-for="kbps in [8, 32, 128, 256, 512, 1000, 2000, 10000]" :key="kbps" :value="kbps">{{ kbps }} kb/s</option>
        </select>
      </label>
    </div>
    <p class="link-note">{{ bandwidth ? 'Each codec has an independent link at the selected rate.' : 'Set a bandwidth limit to include payload transmission time.' }}</p>

    <div class="workspace">
      <section v-if="game" class="workspace-pane">
        <h3 class="pane-title">Server world</h3>
        <GameMap title="Server world map" :world="stream.document as GameWorld" />
      </section>
      <label v-else class="workspace-pane">
        <span class="pane-title">Source YAML</span>
        <textarea class="pane-content" :value="source" :readonly="playing" spellcheck="false" @input="sendEdit" />
      </label>
      <section class="workspace-pane">
        <h3 class="pane-title">Changes · JSON Patch in YAML</h3>
        <pre class="pane-content" tabindex="0" aria-label="JSON Patch in YAML">{{ patchValue }}</pre>
      </section>
      <section class="workspace-pane">
        <h3 class="pane-title">Encoded payload · PatchPack</h3>
        <pre class="pane-content bytecode" tabindex="0" aria-label="PatchPack encoded bytes">{{ patchPackValue }}</pre>
      </section>
      <section class="workspace-pane">
        <label class="pane-title codec-select">
          <span>Encoded payload</span>
          <select v-model="selectedCodec" aria-label="Comparison codec">
            <option v-for="row in competitors" :key="row.name" :value="row.name">{{ row.name }}</option>
          </select>
        </label>
        <pre class="pane-content bytecode" tabindex="0" :aria-label="`${selectedCodec} encoded bytes`">{{ comparisonValue }}</pre>
      </section>
    </div>
    <div v-if="error || available < stream.rows.length" class="stream-alerts">
      <pre v-if="error" class="error" role="alert">{{ error }}</pre>
      <ul v-else class="unavailable" role="alert">
        <template v-for="row in stream.rows" :key="row.name">
          <li v-if="row.error">{{ row.name }} disconnected. {{ row.error }} Restart the stream to reconnect.</li>
        </template>
      </ul>
    </div>

    <h2 class="metrics-title">Stream latency and traffic</h2>
    <p class="status stream-status" tabindex="0">
      <strong>{{ playing ? 'Streaming' : 'Paused' }}</strong>
      · {{ stream.updates }} {{ stream.updates === 1 ? 'update' : 'updates' }} sent
      · {{ stream.pending }} in flight
      · {{ available }} / {{ stream.rows.length }} clients connected
    </p>
    <div class="charts">
      <ul class="chart-legend" aria-label="Chart legend">
        <li v-for="codec in series" :key="codec.name">
          <svg width="22" height="10" aria-hidden="true">
            <path d="M1,5H21" :stroke="codec.color" :stroke-dasharray="codec.dash" stroke-width="2" />
          </svg>
          {{ codec.name }}
        </li>
      </ul>
      <div class="columns">
        <StreamChart title="Change-to-apply delay" unit="ms" metric="delayMs" :history="stream.history" :series="series" />
        <StreamChart title="Cumulative traffic" unit="B" metric="totalBytes" :history="stream.history" :series="series" />
      </div>
    </div>
    <div class="table-scroll" tabindex="0" aria-label="Live codec measurements">
      <table>
        <thead>
          <tr>
            <th scope="col">Codec</th>
            <th scope="col">Snapshot</th>
            <th scope="col">Latest update</th>
            <th scope="col">Total traffic</th>
            <th scope="col">Latest change-to-apply</th>
            <th scope="col">Average delay</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in stream.rows" :key="row.name">
            <th scope="row">{{ row.name }}</th>
            <td>{{ row.snapshot ? `${row.snapshot.byteLength.toLocaleString()} B` : '—' }}</td>
            <td>{{ row.latest ? `${row.latest.byteLength.toLocaleString()} B` : '—' }}</td>
            <td>{{ row.totalBytes.toLocaleString() }} B</td>
            <td>{{ row.lastDelayMs === undefined ? '—' : timing(row.lastDelayMs) }}</td>
            <td>{{ row.updates ? timing(row.totalDelayMs / row.updates) : '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <template v-if="game">
      <h2>Bandwidth comparison</h2>
      <div class="actions">
        <button type="button" class="primary" :disabled="comparing" @click="runComparison">
          {{ comparing ? 'Measuring…' : 'Compare bandwidths' }}
        </button>
        <span class="status">{{ comparisonUpdates }} updates at 20 changes/s</span>
      </div>
      <p v-if="comparisonError" class="error" role="alert">{{ comparisonError }}</p>
      <template v-if="comparison">
        <p class="status">Modeled p95 change-to-apply delay at {{ comparison.delay }} ms one-way latency. Traffic includes the snapshot.</p>
        <div class="table-scroll" tabindex="0" aria-label="Game bandwidth comparison">
          <table>
            <thead>
              <tr>
                <th scope="col">Codec</th>
                <th scope="col">Snapshot</th>
                <th scope="col">Avg. per update</th>
                <th scope="col">Total traffic</th>
                <th v-for="rate in comparisonRates" :key="rate" scope="col">{{ rate ? `${rate.toLocaleString()} kb/s` : 'Unlimited' }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in comparison.rows" :key="row.name">
                <th scope="row">{{ row.name }}</th>
                <td>{{ size(row.snapshot) }}</td>
                <td>{{ size(row.bytesPerUpdate) }}</td>
                <td>{{ size(row.totalBytes) }}</td>
                <td v-for="(delay, index) in row.p95" :key="comparisonRates[index]">{{ timing(delay) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </template>


  </div>
</template>

<style scoped>
.playground { margin: 24px 0 32px; }
.columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.workspace { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.workspace-pane { display: grid; grid-template-rows: 36px 236px; gap: 8px; min-width: 0; }
.workspace .pane-title {
  display: flex;
  align-items: center;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.2;
  margin: 0;
}
.pane-content {
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  color: var(--vp-c-text-1);
  font: 13px/1.6 var(--vp-font-family-mono);
  padding: 12px;
}
.workspace .pane-content {
  height: 100%;
  margin: 0;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  resize: none;
  scrollbar-gutter: stable;
  tab-size: 2;
  white-space: pre;
  width: 100%;
}
.workspace .bytecode {
  font-size: 7px;
  line-height: 1.55;
  overflow-x: hidden;
  white-space: normal;
}
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
button, select {
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  color: var(--vp-c-text-1);
  font-size: 13px;
  padding: 5px 12px;
  font-weight: 600;
}
button:disabled { opacity: 0.5; cursor: default; }
button:not(:disabled):hover, select:hover { background: var(--vp-c-bg-soft); }
button.primary { background: var(--vp-c-brand-3); color: var(--vp-c-white); border-color: transparent; }
button.primary:hover { background: var(--vp-c-brand-2); }
:focus-visible { outline: 2px solid var(--vp-c-brand-1); outline-offset: 3px; }
.status, .codec-select, .pace, .link-note { color: var(--vp-c-text-2); font-size: 13px; }
.table-scroll { overflow-x: auto; border: 1px solid var(--vp-c-divider); border-radius: 8px; }
.table-scroll table { display: table; width: 100%; min-width: 580px; margin: 0; font-variant-numeric: tabular-nums; }
.table-scroll :is(td, th) { white-space: nowrap; }
.table-scroll :is(td, th):nth-child(n + 2) { text-align: right; }
.table-scroll th:first-child { position: sticky; left: 0; background: var(--vp-c-bg); }
.table-scroll th[scope='row'] { color: var(--vp-c-text-1); }
.error { white-space: pre-wrap; color: var(--vp-c-danger-1); }
.stream-alerts { max-height: 40px; margin-top: 8px; overflow: auto; }
.stream-alerts :is(pre, ul) { color: var(--vp-c-danger-1); margin: 0; font-size: 12px; line-height: 1.5; }
.stream-actions { margin-top: 0; margin-bottom: 12px; }
.playground .link-note { margin: 0 0 12px; }
.status strong { color: var(--vp-c-text-1); }
.playground .metrics-title { margin: 12px 0 10px; padding-top: 12px; }
.charts {
  --series-0: #087762;
  --series-1: #aa4120;
  --series-2: #80540d;
  --series-3: #3d54b3;
  --series-4: #a73a73;
  display: grid;
  gap: 12px;
  margin: 12px 0 16px;
  min-width: 0;
}
:global(.dark) .charts {
  --series-0: #52d6b1;
  --series-1: #ff9a76;
  --series-2: #f0bc63;
  --series-3: #a0afff;
  --series-4: #f08dc1;
}
.chart-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; list-style: none; margin: 0; padding: 0; }
.chart-legend li { display: flex; align-items: center; gap: 5px; font-size: 13px; margin: 0; }
.play-button { min-width: 70px; }
.workspace .codec-select { color: var(--vp-c-text-1); display: flex; gap: 8px; justify-content: space-between; }
.codec-select select { max-width: 56%; min-width: 0; }
.pace { display: flex; align-items: center; gap: 8px; }
.playground .status { font-variant-numeric: tabular-nums; }
.stream-status { overflow-x: auto; scrollbar-width: none; white-space: nowrap; }
@media (max-width: 640px) {
  .workspace { grid-template-columns: minmax(0, 1fr); }
  .workspace-pane { grid-template-rows: 32px 180px; }
}
@media (max-width: 620px) {
  .columns { grid-template-columns: minmax(0, 1fr); }
  .status { flex-basis: 100%; }
}
</style>
