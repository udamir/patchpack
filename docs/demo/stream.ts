import { Decoder as MessagePackDecoder, Encoder as MessagePackEncoder } from "@msgpack/msgpack"
import { decode as decodeCbor, encode as encodeCbor } from "cborg"
import { parseDocument } from "yaml"
import { applyDecodedPatches, PatchDecoder, PatchEncoder, type JsonPatch } from "../../src/index"

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonRecord
export type JsonRecord = { [key: string]: JsonValue }
export type Document = JsonRecord | JsonValue[]
type Bytes = Uint8Array<ArrayBufferLike>
type Codec = { name: string; encode(value: unknown): Bytes; decode(bytes: Bytes): unknown }
type Receiver = { state: Document; apply(bytes: Bytes): void }
export type Transport = {
  name: string
  snapshot(state: Document): Bytes
  connect(bytes: Bytes): Receiver
  encode(patches: JsonPatch[]): Bytes
}
type StreamRow = {
  name: string
  receiver: Receiver | undefined
  snapshot: Bytes | undefined
  latest: Bytes | undefined
  lastDelayMs: number | undefined
  encodeMs: number
  applyMs: number
  totalBytes: number
  totalDelayMs: number
  updates: number
  error: string | undefined
}
export type StreamSample = {
  update: number
  codecs: { delayMs: number | null; totalBytes: number }[]
}
export const historyLimit = 60

const utf8 = new TextEncoder()
const text = new TextDecoder("utf-8", { ignoreBOM: true })
const messagePackEncoder = new MessagePackEncoder()
const messagePackDecoder = new MessagePackDecoder()
const codecs: readonly Codec[] = [
  { name: "JSON (UTF-8)", encode: value => utf8.encode(JSON.stringify(value)), decode: bytes => JSON.parse(text.decode(bytes)) },
  {
    name: "MessagePack",
    encode: value => messagePackEncoder.encode(value),
    decode: bytes => messagePackDecoder.decode(bytes),
  },
  { name: "CBOR", encode: value => encodeCbor(value), decode: bytes => decodeCbor(bytes) },
]

function normalize(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value)) return value === 0 ? 0 : value
  if (typeof value === "bigint") {
    const number = Number(value)
    if (Number.isSafeInteger(number)) return number
    throw new Error("Use integers in JavaScript’s safe range or quote them as strings.")
  }
  if (Array.isArray(value)) return value.map(normalize)
  if (value instanceof Map) {
    const fields = Array.from(value, ([key, item]) => {
      if (typeof key !== "string") throw new Error("Mapping keys must be strings.")
      return [key, normalize(item)] as const
    })
    return Object.fromEntries(fields)
  }
  throw new Error("Use JSON-compatible values. Dates can be entered as quoted strings.")
}

export function parseYaml(source: string): Document {
  try {
    const document = parseDocument(source, { schema: "core", stringKeys: true, intAsBigInt: true })
    const error = document.errors[0] ?? document.warnings[0]
    if (error) throw error
    const value = normalize(document.toJS({ mapAsMap: true, maxAliasCount: 0 }))
    if (value === null || typeof value !== "object") throw new Error("Start with a mapping or sequence.")
    return value
  } catch (error) {
    throw new Error(`Source YAML\n${message(error)}`)
  }
}

const record = (value: JsonValue): value is JsonRecord => value !== null && typeof value === "object" && !Array.isArray(value)
const childPath = (path: string, key: string | number) => `${path}/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`

function diff(before: JsonValue, after: JsonValue, path: string, patches: JsonPatch[]) {
  if (Object.is(before, after)) return
  if (Array.isArray(before) && Array.isArray(after)) {
    const common = Math.min(before.length, after.length)
    for (let i = 0; i < common; i++) diff(before[i]!, after[i]!, childPath(path, i), patches)
    for (let i = before.length - 1; i >= after.length; i--) patches.push({ op: "remove", path: childPath(path, i) })
    for (let i = common; i < after.length; i++) patches.push({ op: "add", path: childPath(path, i), value: after[i] })
    return
  }
  if (record(before) && record(after)) {
    for (const key of Object.keys(before)) {
      if (Object.hasOwn(after, key)) diff(before[key]!, after[key]!, childPath(path, key), patches)
      else patches.push({ op: "remove", path: childPath(path, key) })
    }
    for (const key of Object.keys(after)) {
      if (!Object.hasOwn(before, key)) patches.push({ op: "add", path: childPath(path, key), value: after[key] })
    }
    return
  }
  patches.push({ op: "replace", path, value: after })
}


function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function equal(before: JsonValue, after: JsonValue): boolean {
  if (Object.is(before, after)) return true
  if (Array.isArray(before) && Array.isArray(after)) {
    return before.length === after.length && before.every((value, i) => equal(value, after[i]!))
  }
  if (record(before) && record(after)) {
    const keys = Object.keys(before)
    return keys.length === Object.keys(after).length &&
      keys.every(key => Object.hasOwn(after, key) && equal(before[key]!, after[key]!))
  }
  return false
}

function verify(actual: Document, expected: Document) {
  if (!equal(actual, expected)) throw new Error("Client state differs from the source.")
}

function transports(extra: readonly Transport[]): Transport[] {
  const encoder = new PatchEncoder()
  return [
    {
      name: "PatchPack",
      snapshot: state => encoder.reset(state),
      encode: patches => encoder.encode(patches),
      connect(bytes) {
        const decoder = new PatchDecoder()
        const state = decoder.bindState<Document>(bytes)
        return { state, apply: frame => decoder.applyBound(frame) }
      },
    },
    ...extra,
    ...codecs.map((codec): Transport => ({
      name: codec.name,
      snapshot: state => codec.encode(state),
      connect(bytes) {
        const state = codec.decode(bytes) as Document
        return { state, apply: frame => applyDecodedPatches(state, codec.decode(frame) as JsonPatch[]) }
      },
      encode: patches => codec.encode(patches),
    })),
  ]
}

type PendingFrame = {
  update: number
  next: Document
  bytes: Bytes
  startedAt: number
  readyAt: number
}

type Link = {
  queue: PendingFrame[]
  sendEndsAt: number
  timer: ReturnType<typeof setTimeout> | undefined
}

export function startStream(initial: Document, onDelivery?: () => void, extra: Transport[] = []) {
  let document = initial
  let updates = 0
  let patches: JsonPatch[] = []
  let prepareMs = 0
  const pending = new Map<number, number>()
  const connections = transports(extra).map(transport => {
    const row: StreamRow = {
      name: transport.name,
      receiver: undefined,
      snapshot: undefined,
      latest: undefined,
      lastDelayMs: undefined,
      encodeMs: 0,
      applyMs: 0,
      totalBytes: 0,
      totalDelayMs: 0,
      updates: 0,
      error: undefined,
    }
    try {
      row.snapshot = transport.snapshot(initial)
      row.totalBytes = row.snapshot.byteLength
      const connected = transport.connect(row.snapshot)
      verify(connected.state, initial)
      row.receiver = connected
    } catch (error) {
      row.error = message(error)
    }
    const link: Link = { queue: [], sendEndsAt: 0, timer: undefined }
    return { transport, row, link }
  })
  const rows = connections.map(({ row }) => row)
  const sample = (update: number): StreamSample => ({
    update,
    codecs: rows.map(row => ({ delayMs: null, totalBytes: row.totalBytes })),
  })
  let history = [sample(0)]

  function deliver(index: number, { update, bytes, next, startedAt }: PendingFrame) {
    const row = rows[index]!
    if (row.receiver && !row.error) {
      try {
        const applyStartedAt = performance.now()
        row.receiver.apply(bytes)
        const appliedAt = performance.now()
        row.applyMs = appliedAt - applyStartedAt
        const delayMs = appliedAt - startedAt
        verify(row.receiver.state, next)
        row.lastDelayMs = delayMs
        row.totalDelayMs += delayMs
        row.updates++
        history = history.map(point => point.update === update ? {
          update,
          codecs: point.codecs.map((codec, slot) => slot === index ? { ...codec, delayMs } : codec),
        } : point)
      } catch (error) {
        row.error = message(error)
      }
    }
    const outstanding = pending.get(update)!
    if (outstanding === 1) pending.delete(update)
    else pending.set(update, outstanding - 1)
  }

  function flush(index: number, link: Link) {
    link.timer = undefined
    let changed = false
    while (link.queue[0] && link.queue[0].readyAt <= performance.now()) {
      deliver(index, link.queue.shift()!)
      changed = true
    }
    if (link.queue[0]) {
      link.timer = setTimeout(() => flush(index, link), Math.max(0, link.queue[0]!.readyAt - performance.now()))
    }
    if (changed) onDelivery?.()
  }

  return {
    get document() { return document },
    get prepareMs() { return prepareMs },
    get updates() { return updates },
    get pending() { return pending.size },
    get patches() { return patches },
    get history(): readonly StreamSample[] { return history },
    rows,
    dispose() {
      for (const { link } of connections) {
        clearTimeout(link.timer)
        link.timer = undefined
        link.queue.length = 0
      }
      pending.clear()
    },
    send(next: Document, { delayMs = 0, bandwidthKbps = 0, startedAt = performance.now() } = {}) {
      if (Array.isArray(document) !== Array.isArray(next)) {
        throw new Error("Use Restart stream to change between a mapping and a sequence.")
      }
      const changes: JsonPatch[] = []
      diff(document, next, "", changes)
      if (!changes.length) return false
      prepareMs = performance.now() - startedAt
      const update = ++updates
      const frames = connections.flatMap(({ transport, row, link }, index) => {
        row.latest = undefined
        if (!row.receiver || row.error) return []
        try {
          const encodeStartedAt = performance.now()
          const bytes = transport.encode(changes)
          row.encodeMs = performance.now() - encodeStartedAt
          row.latest = bytes
          row.totalBytes += bytes.byteLength

          const sentAt = performance.now()
          const transmissionMs = bandwidthKbps > 0 ? bytes.byteLength * 8 / bandwidthKbps : 0
          // The next packet can enter the link during propagation of the previous one.
          link.sendEndsAt = Math.max(sentAt, link.sendEndsAt) + transmissionMs
          const readyAt = Math.max(link.sendEndsAt + delayMs, link.queue.at(-1)?.readyAt ?? 0)
          return [{ index, link, frame: { update, next, bytes, startedAt, readyAt } }]
        } catch (error) {
          row.error = message(error)
          return []
        }
      })
      document = next
      patches = changes
      history = [...history.slice(1 - historyLimit), sample(update)]
      if (frames.length) pending.set(update, frames.length)
      for (const { index, link, frame } of frames) {
        const wait = frame.readyAt - performance.now()
        if (!link.queue.length && wait <= 0) {
          deliver(index, frame)
        } else {
          link.queue.push(frame)
          link.timer ??= setTimeout(() => flush(index, link), Math.max(0, wait))
        }
      }
      return true
    },
  }
}
