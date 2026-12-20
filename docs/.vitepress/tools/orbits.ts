import assert from 'node:assert/strict'
import { resolve } from 'node:path'

import answers from '../../../tests/site/fixtures/answers.json' with { type: 'json' }
import records from '../../../tests/site/fixtures/records.json' with { type: 'json' }

type Binding = typeof import('../../../rust/pkg/orbit.js')

// Each wasm-bindgen module remembers its first instance. Give each binary a
// separate module and compare the actual bytes of the typed arrays, NaNs included.
const sample = async (path: string) => {
  const binary = Bun.file(path)
  const binding: Binding = await import(`${resolve(path, '../orbit.js')}?${encodeURIComponent(path)}`)
  const { memory } = binding.initSync({ module: await binary.arrayBuffer() })
  const orbits = new binding.Orbits()
  const fields = answers.fields.slice(3) as (keyof (typeof records)[number])[]
  orbits.extend(
    records.map(record => record.EPOCH),
    records.flatMap(record => fields.map(field => Number(record[field])))
  )
  const window = [Date.parse(answers.start), 721, 120] as const
  const { latitude, longitude } = answers.spot
  const grid = new binding.Grid(orbits, ...window)
  grid.fill(orbits, 0, orbits.size)
  const { counts, risen } = grid.sight(latitude, longitude)
  const tracer = new binding.Tracer(latitude, longitude, ...window)
  const { offsets, passes, track } = tracer.trace(orbits, risen)
  assert.ok(passes.length)
  const results = {
    counts,
    risen,
    offsets,
    track: new Uint8Array(track.buffer),
    passes: passes.map(p => [
      p.row,
      p.earlier,
      p.later,
      p.heading,
      p.height,
      p.peakAt,
      p.peak,
      p.range,
      p.riseAt,
      p.riseAz,
      p.setAt,
      p.setAz
    ]),
    looks: records.map((_, row) => {
      const { elevations, azimuths } = tracer.looks(orbits, row)
      return [new Uint8Array(elevations.buffer), new Uint8Array(azimuths.buffer)]
    })
  }
  return { memory, results, size: binary.size }
}

if (import.meta.main) {
  const [first, ...others] = process.argv.slice(2)
  assert.ok(first && others.length)
  const before = await sample(first)
  for (const path of others) {
    const after = await sample(path)
    assert.notEqual(before.memory, after.memory)
    assert.deepStrictEqual(after.results, before.results)
    console.log(
      `Identical results for ${records.length} orbits and ${before.results.passes.length} passes (${before.size} → ${after.size} bytes)`
    )
  }
}
