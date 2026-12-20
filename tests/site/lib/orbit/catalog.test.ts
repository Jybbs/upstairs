import { readFile } from 'node:fs/promises'
import { gunzipSync, gzipSync } from 'node:zlib'

import { $ } from 'bun'
import { describe, expect, it, vi } from 'vitest'

import { encode } from '../../../../docs/.vitepress/catalog/encode.ts'
import type { Record } from '../../../../docs/.vitepress/lib/orbit/catalog.ts'
import * as catalog from '../../../../docs/.vitepress/lib/orbit/catalog.ts'
import { kindOf } from '../../../../docs/.vitepress/lib/orbit/kinds.ts'
import { satellitesOf } from '../../../../docs/.vitepress/lib/orbit/scan.ts'
import init, * as orbit from '../../../../rust/pkg/orbit.js'
import answers from '../../fixtures/answers.json' with { type: 'json' }
import full from '../../fixtures/records.json' with { type: 'json' }

const records = full as unknown as Record[]
const fetched = Date.parse('2026-11-06T18:53:57.264Z')
const LIMIT = 450_000

const read = async (file: Uint8Array<ArrayBuffer>) => {
  const segments: { fetched: number; records: Record[] }[] = []
  for await (const segment of catalog.segmentsOf(new Blob([file]).stream())) segments.push(segment)
  return segments
}

const segments = await read(encode(fetched, records))
const decoded = segments.flatMap(segment => segment.records)
const byId = new Map(decoded.map(record => [record.NORAD_CAT_ID, record]))
const cases = records.map(record => [record.OBJECT_NAME, record] as const)
const fieldsOf = (record: Record) => Object.fromEntries(catalog.FIELDS.map(field => [field, record[field]]))

describe('the catalog file', () => {
  it.each([
    [NaN, 1, 1],
    [Infinity, 0, 1],
    [-Infinity, 2, 1],
    [1e20, 0, 1],
    [0, 1, NaN],
    [0, 0, Infinity],
    [0, 2, -Infinity],
    [0, 3, 5e12],
    [0, 2, -1e20]
  ])(
    'rejects a window starting at %s with %s samples %s seconds apart without trapping',
    async (start, samples, step) => {
      const wasm = new URL('../../../../rust/pkg/orbit_bg.wasm', import.meta.url)
      await init({ module_or_path: await readFile(wasm) })
      const orbits = new orbit.Orbits()
      expect(() => new orbit.Grid(orbits, start, samples, step)).toThrow(/sample/)
      expect(() => new orbit.Tracer(0, 0, start, samples, step)).toThrow(/sample/)
      const grid = new orbit.Grid(orbits, fetched, 0, 0)
      grid.fill(orbits, 1, 0)
      const sight = grid.sight(0, 0)
      expect([sight.counts.length, sight.risen.length]).toEqual([0, 0])
      sight.free()
      grid.free()
      orbits.free()
    }
  )

  it.each(cases)('keeps every field of %s', (_, record) => {
    expect(fieldsOf(byId.get(record.NORAD_CAT_ID)!)).toEqual(fieldsOf(record))
  })

  it('keeps the fields the known answers place each record from', () => {
    expect(catalog.FIELDS).toEqual(answers.fields)
  })

  it.each([answers, ...answers.elsewhere])(
    'places each record, segment by segment, where the known answers ' + 'do at $spot',
    async ({ grid: { counts, risen }, spot }) => {
      const wasm = new URL('../../../../rust/pkg/orbit_bg.wasm', import.meta.url)
      await init({ module_or_path: await readFile(wasm) })
      const orbits = new orbit.Orbits()
      for (const segment of segments) {
        orbits.extend(
          segment.records.map(record => record.EPOCH),
          catalog.elementsOf(segment.records)
        )
      }
      const grid = new orbit.Grid(orbits, Date.parse(answers.start), counts.length, answers.grid.step)
      grid.fill(orbits, 0, orbits.size)
      const sighting = grid.sight(spot.latitude, spot.longitude)
      const seen = Array.from(sighting.risen, row => satellitesOf(decoded)[row].id)
      expect(Array.from(sighting.counts)).toEqual(counts)
      expect(seen.toSorted()).toEqual(risen.toSorted())
    }
  )

  it.each([
    ['a prefix ending inside a surrogate pair', ['X 🛰', 'X 🛸']],
    ['a prefix longer than 255 characters', ['A'.repeat(300), `${'A'.repeat(300)}B`]]
  ])('keeps names sharing %s', async (_, names) => {
    const named = names.map((name, row) => ({ ...records[0], OBJECT_NAME: name, NORAD_CAT_ID: row + 1 }))
    const [first] = await read(encode(fetched, named))
    expect(first.records.map(record => record.OBJECT_NAME)).toEqual(names)
  })

  it('reads both empty partitions', async () => {
    expect(await read(encode(fetched, []))).toEqual([
      { fetched, records: [] },
      { fetched, records: [] }
    ])
  })

  it('reads both partitions from one-byte chunks, including split UTF-8 names and gzip trailer', async () => {
    const named = ['X 🛰', 'STARLINK-123'].map((name, row) => ({ ...records[row], OBJECT_NAME: name }))
    const file = encode(fetched, named)
    let at = 0
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        if (at === file.length) controller.close()
        else controller.enqueue(file.subarray(at, ++at))
      }
    })
    const loaded = []
    for await (const segment of catalog.segmentsOf(stream)) loaded.push(segment.records)
    expect(loaded).toEqual(named.map(record => [fieldsOf(record)]))
    expect(stream.locked).toBe(false)
  })

  it.each([
    ['no partitions', 12, 0],
    ['one partition', 12, 1],
    ['an extra partition', 12, 3],
    ['too many rows', catalog.HEAD, 0xffffffff],
    ['too many suffix bytes', catalog.HEAD + 4, 0xffffffff],
    ['suffixes without rows', catalog.HEAD + catalog.SEGMENT_HEAD + 4, 1]
  ])('rejects %s before allocating a body', async (_, offset, count) => {
    const bytes = gunzipSync(encode(fetched, []))
    bytes.writeUInt32LE(count, offset)
    await expect(read(gzipSync(bytes))).rejects.toThrow(/header|length|rows/)
  })

  it.each([
    ['an invalid UTF-8 byte', -1, 0xff],
    ['an extra suffix', -1, 10],
    ['a missing suffix', -2, 65],
    ['a prefix longer than the preceding name', -6, 4],
    ['a prefix on the first name', -7, 1]
  ])('rejects %s in a segment', async (_, offset, byte) => {
    const named = ['ABC', 'D'].map((name, row) => ({ ...records[row], NORAD_CAT_ID: row, OBJECT_NAME: name }))
    const bytes = gunzipSync(encode(fetched, named))
    bytes[bytes.length - catalog.SEGMENT_HEAD + offset] = byte
    await expect(read(gzipSync(bytes))).rejects.toThrow(Error)
  })

  it.each([
    ['trailing data inside gzip', (file: Uint8Array) => gzipSync(new Uint8Array([...gunzipSync(file), 1]))],
    ['trailing compressed bytes', (file: Uint8Array) => new Uint8Array([...file, 1, 2])],
    ['an empty gzip member', (file: Uint8Array) => new Uint8Array([...file, ...gzipSync('')])],
    ['a bad checksum', (file: Uint8Array) => file.with(-8, file.at(-8)! ^ 1)],
    ['a truncated trailer', (file: Uint8Array) => file.slice(0, -1)]
  ])('withholds the second segment on %s', async (_, damage) => {
    const stream = new Blob([damage(encode(fetched, records))]).stream()
    const seen = []
    const load = async () => {
      for await (const segment of catalog.segmentsOf(stream)) seen.push(segment)
    }
    await expect(load()).rejects.toThrow(Error)
    expect(seen.length).toBeLessThan(2)
  })

  it('carries the time it was fetched', () => {
    expect(segments.map(segment => segment.fetched)).toEqual([fetched, fetched])
  })

  it('reads every record but Starlink’s first', () => {
    const kindsOf = (listed: Record[]) => new Set(listed.map(record => kindOf(record.OBJECT_NAME)))
    const [first, second] = segments.map(segment => kindsOf(segment.records))
    expect(first.has('starlink')).toBe(false)
    expect(second).toEqual(new Set(['starlink']))
  })

  it('reads the records before Starlink’s while the rest of the file is still missing', async () => {
    const others = records.filter(record => kindOf(record.OBJECT_NAME) !== 'starlink')
    const cut = gunzipSync(encode(fetched, others)).length
    const stream = new Blob([gzipSync(gunzipSync(encode(fetched, records)).subarray(0, cut))]).stream()
    const { value } = await catalog.segmentsOf(stream).next()
    expect(value?.records).toHaveLength(others.length)
  })

  it.each([
    ['a file cut short', (file: Uint8Array) => file.subarray(0, file.length / 2), /ends early/],
    ['another layout', (file: Uint8Array) => file.with(0, file[0] ^ 0xff), /layout/]
  ] as const)('rejects %s', async (_, damage, error) => {
    await expect(read(gzipSync(damage(gunzipSync(encode(fetched, records)))))).rejects.toThrow(error)
  })

  it.each([
    ['a value it cannot hold exactly', { BSTAR: 2 ** 40 + 0.5 }, /BSTAR/],
    ['a value with no decimal form', { ECCENTRICITY: 1e-30 }, /no decimal form/],
    ['an epoch with no fraction of a second', { EPOCH: '2026-11-09T12:00:00' }, /EPOCH/],
    ['a name holding a line break', { OBJECT_NAME: 'TWO\nLINES' }, /OBJECT_NAME/]
  ] as const)('fails on %s', (_, field, error) => {
    expect(() => encode(fetched, [{ ...records[0], ...field }])).toThrow(error)
  })

  it(`stays under ${LIMIT.toLocaleString()} bytes for the whole active catalog`, async () => {
    const file = await readFile(new URL('../../fixtures/catalog.bin', import.meta.url))
    const whole = (await read(file)).flatMap(segment => segment.records)
    expect(whole.length).toBeGreaterThan(10_000)
    expect(encode(fetched, whole).length).toBeLessThan(LIMIT)
  })
})

describe('the ages of a catalog', () => {
  it('reads the age of each record in days, from its epoch to the time the catalog was fetched', () => {
    expect([...catalog.agesOf(records, fetched)]).toEqual(
      records.map(record => (fetched - catalog.timeOf(record.EPOCH)) / catalog.DAY)
    )
  })
})

describe('the epoch of a record', () => {
  it.each(['America/New_York', 'Asia/Tokyo'])('reads an epoch as UTC to the millisecond in %s', async zone => {
    // Bun threads share the process time zone. Start each clock in its own process.
    const read = `import { timeOf } from './.vitepress/lib/orbit/catalog.ts'
      console.log(timeOf('2026-11-06T11:57:30.504672'))`
    const epoch = await $`TZ=${zone} bun -e ${read}`.text()
    expect(Number(epoch)).toBe(Date.UTC(2026, 10, 6, 11, 57, 30, 504))
  })
})

describe('the body of the catalog file', () => {
  it('returns the body the server sends', async () => {
    const response = new Response('catalog')
    vi.stubGlobal('fetch', async () => response)
    expect(await catalog.bodyOf(catalog.FILE)).toBe(response.body)
  })

  it.each([
    ['an error', new Response('', { status: 503 }), 503],
    ['an empty body', new Response(null, { status: 204 }), 204]
  ])('throws where the server answers with %s', async (_, response, status) => {
    vi.stubGlobal('fetch', async () => response)
    await expect(catalog.bodyOf(catalog.FILE)).rejects.toThrow(`The catalog answered ${status}`)
  })
})
