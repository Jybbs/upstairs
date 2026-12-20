/**
 * Reads the compressed catalog file, a head followed by segments of records
 * stored as columns of 32-bit integers, and judges how old a catalog is.
 */
export type Record = {
  readonly [Field in typeof FIELDS[number]]: Field extends 'OBJECT_NAME' | 'EPOCH' ? string : number
}

/**
 * Days old past which positions may drift, and past which none are drawn.
 */
export const AGES = { limit: 14, warn: 3 } as const
export const DAY  = 86_400_000
/**
 * The decimal fields in file order, each a column of whole mantissas beside
 * their powers of ten, mapped to whether the column holds differences from the
 * row before.
 */
export const DECIMALS = {
  MEAN_MOTION       : false,
  ECCENTRICITY      : false,
  INCLINATION       : true,
  RA_OF_ASC_NODE    : true,
  ARG_OF_PERICENTER : false,
  MEAN_ANOMALY      : false,
  BSTAR             : false
} as const
/**
 * The name of the catalog file, both where the site requests it and where
 * Workers KV stores it.
 */
export const FILE = 'catalog.bin'
/**
 * The version of the file layout, the first value of every catalog file.
 */
export const FORMAT = 1
/**
 * Bytes before the first segment, holding the layout version, the time
 * fetched, and the segment count.
 */
export const HEAD = 16
/**
 * Bytes opening a segment, holding its record count and the length of its
 * name tails.
 */
export const SEGMENT_HEAD = 8
/**
 * Format 1 carries one partition for Starlink after the other satellites.
 */
export const SEGMENTS = 2
/**
 * The microseconds in one unit of an epoch's time of day, a hundred-millionth
 * of a day.
 */
export const TICK = 864
/**
 * The line the map's readout and each drawing show where the catalog file did
 * not load.
 */
export const UNLOADED = 'The catalog did not load'
/**
 * Every field a catalog record keeps.
 */
export const FIELDS = [
  'OBJECT_NAME', 'NORAD_CAT_ID', 'EPOCH', ...Object.keys(DECIMALS) as (keyof typeof DECIMALS)[]
] as const
/**
 * Bytes per record before the name tails, for the id, the epoch, the decimals,
 * and the shared prefix.
 */
const WIDTH = 4 + 8 + 5 * Object.keys(DECIMALS).length + 1

/**
 * The grid counts sightings in unsigned 16-bit integers. Bound the name
 * bytes separately before allocating a segment from its untrusted header.
 */
const MAX_ROWS  = 0xffff
const MAX_TAILS = 8 * 1024 * 1024

const lengthOf = (count: number, tails: number) => {
  if (!Number.isInteger(count) || count < 0 || count > MAX_ROWS || tails < Math.max(0, count - 1)
      || tails > MAX_TAILS || (!count && tails)) throw new Error('Invalid catalog segment length')
  return WIDTH * count + tails
}

/**
 * Reads a column of 32-bit integers stored as four planes of bytes, lowest
 * first, undoing the zigzag differences of a delta column.
 */
const columnOf = (bytes: Uint8Array, count: number, delta: boolean) => {
  const column = new Int32Array(count)
  for (let row = 0, last = 0; row < count; row++) {
    const value = bytes[row] | bytes[count + row] << 8 | bytes[2 * count + row] << 16
                | bytes[3 * count + row] << 24
    column[row] = delta ? last += (value >>> 1) ^ -(value & 1) : value
  }
  return column
}

const epochOf = (day: number, ticks: number) => {
  const micros = ticks * TICK
  const second = new Date(day * DAY + Math.floor(micros / 1000)).toISOString().slice(0, 19)
  return `${second}.${String(micros % 1e6).padStart(6, '0')}`
}

/**
 * Reads each piece into one allocation, carrying the unused part of the
 * last chunk into the next read.
 */
class Reader {
  private held: Uint8Array = new Uint8Array()
  private length = 0
  private size = 0
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>

  constructor(stream: ReadableStream<Uint8Array<ArrayBuffer>>, signal?: AbortSignal) {
    // Gzip ends with the uncompressed size in little-endian order. Some
    // decompressors also accept a second member, even one with no output.
    const trailer = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform: (chunk, controller) => {
        for (const byte of chunk.subarray(-4)) this.size = (this.size >>> 8) | (byte << 24)
        controller.enqueue(chunk)
      }
    })
    const compressed = stream.pipeThrough(trailer, { signal })
    this.reader      = compressed.pipeThrough(new DecompressionStream('gzip')).getReader()
  }

  async read(length: number) {
    const piece = new Uint8Array(length)
    this.length += length
    for (let at = 0; at < length;) {
      if (!this.held.length) {
        const { done, value } = await this.reader.read()
        if (done) throw new Error('The catalog file ends early')
        this.held = value
      }
      const part = this.held.subarray(0, length - at)
      piece.set(part, at)
      at += part.length
      this.held = this.held.subarray(part.length)
    }
    return piece
  }

  async end() {
    while (!this.held.length) {
      const { done, value } = await this.reader.read()
      if (done && this.size === this.length) return
      if (done) break
      this.held = value
    }
    throw new Error('The catalog file has trailing bytes or an invalid gzip trailer')
  }

  async close() {
    await this.reader.cancel().catch(() => {})
    this.reader.releaseLock()
  }
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/**
 * Returns the days from `from` to `to`, both Unix times in milliseconds.
 */
export const ageOf = (from: number, to: number) => (to - from) / DAY

/**
 * The age in days of each record's element set at `fetched`, in the records'
 * order.
 */
export const agesOf = (records: readonly Record[], fetched: number) =>
  Float64Array.from(records, record => ageOf(timeOf(record.EPOCH), fetched))

/**
 * Returns the body of the catalog file at `url`, throwing where the server
 * answers with an error or an empty body.
 */
export const bodyOf = async (url: string, signal?: AbortSignal) => {
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body || signal?.aborted) {
    await response.body?.cancel().catch(() => {})
    signal?.throwIfAborted()
    throw new Error(`The catalog answered ${response.status}`)
  }
  return response.body
}

/**
 * The decimal fields of each record in turn, in file order, which the
 * WebAssembly module's `Orbits.extend` reads beside the records' epochs.
 */
export const elementsOf = (records: readonly Record[]) => {
  const fields = Object.keys(DECIMALS) as (keyof typeof DECIMALS)[]
  return Float64Array.from(records.flatMap(record => fields.map(field => record[field])))
}

/**
 * The Unix time in milliseconds of a record's epoch, a UTC time, to the
 * millisecond.
 */
export const timeOf = (epoch: string) => Date.parse(`${epoch.slice(0, 23)}Z`)

/**
 * Rebuilds the records of one segment from the bytes after its head.
 */
export const recordsOf = (body: Uint8Array, count: number): Record[] => {
  lengthOf(count, body.length - WIDTH * count)
  if (!count) return []
  let at = 0
  const take = (length: number) => body.subarray(at, at += length)
  const ids      = columnOf(take(4 * count), count, true)
  const days     = columnOf(take(4 * count), count, false)
  const ticks    = columnOf(take(4 * count), count, false)
  const decimals = Object.entries(DECIMALS)
    .map(([field, delta]) => [field, take(count), columnOf(take(4 * count), count, delta)] as const)
  const shared = take(count)
  const utf8   = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const tails  = utf8.decode(body.subarray(at)).split('\n', count + 1)
  if (tails.length !== count) throw new Error('Wrong number of OBJECT_NAME suffixes')

  let name = ''
  return Array.from(ids, (id, row) => {
    const prefix = shared[row]
    if (prefix > name.length || /[\uD800-\uDBFF]/.test(name.charAt(prefix - 1)))
      throw new Error('Invalid OBJECT_NAME prefix')
    name = name.slice(0, prefix) + tails[row]
    const record: { [field: string]: number | string } = {
      EPOCH        : epochOf(days[row], ticks[row]),
      NORAD_CAT_ID : id,
      OBJECT_NAME  : name
    }
    for (const [field, powers, mantissas] of decimals) record[field] = mantissas[row] / 10 ** powers[row]
    return record as unknown as Record
  })
}

/**
 * Reads a compressed catalog file one segment at a time, with the time its
 * elements were fetched from Space-Track.
 */
export async function* segmentsOf(stream: ReadableStream<Uint8Array<ArrayBuffer>>, signal?: AbortSignal) {
  const reader = new Reader(stream, signal)
  try {
    const head   = viewOf(await reader.read(HEAD))
    const format = head.getUint32(0, true)
    if (format !== FORMAT) throw new Error(`The catalog file has layout ${format}, not ${FORMAT}`)
    const fetched = head.getFloat64(4, true)
    if (!Number.isFinite(fetched) || head.getUint32(12, true) !== SEGMENTS)
      throw new Error('Invalid catalog header')
    let total = 0
    for (let segment = 1; segment <= SEGMENTS; segment++) {
      const counts = viewOf(await reader.read(SEGMENT_HEAD))
      const count  = counts.getUint32(0, true)
      total += count
      if (total > MAX_ROWS) throw new Error('Too many catalog rows')
      const length  = lengthOf(count, counts.getUint32(4, true))
      const records = recordsOf(await reader.read(length), count)
      if (segment === SEGMENTS) await reader.end()
      yield { fetched, records }
    }
  } finally {
    await reader.close()
  }
}
