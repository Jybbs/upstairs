// @vitest-environment happy-dom
import { mount }                from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { CONTROLS, PARTS } from '../../../docs/.vitepress/lib/site/guide.ts'
import Locator             from '../../../docs/.vitepress/theme/Locator.tsx'

describe('the miniature of the first screen', () => {
  it.each(PARTS)('names the %s control in its label', part =>
    expect(mount(Locator, { props: { part } }).get('svg').attributes('aria-label'))
      .toBe(CONTROLS[part].caption))

  it.each([
    ['map', 1, 0],
    ['readout', 1, 0],
    ['spot', 2, 2],
    ['strip', 1, 0],
    ['list', 1, 0]
  ] as const)('raises the %s control alone', (part, raised, solid) => {
    const wrapper = mount(Locator, { props: { part } })
    expect([wrapper.findAll('.locator-raised').length, wrapper.findAll('.locator-solid').length])
      .toEqual([raised, solid])
  })

  it.each(PARTS)('raises the strip\'s ridges to differing heights from its line with %s raised', part => {
    const [x, y, width, height] = CONTROLS.strip.outline
    const [ridges, line] = mount(Locator, { props: { part } }).findAll('.locator-ridges path')
      .map(path => [...path.attributes('d')!.matchAll(/([\d.]+) ([\d.]+)/g)].map(([, px, py]) => [+px, +py]))
    const ground = line[0][1]
    const peaks  = ridges.filter((_, at) => at % 3 === 1).map(([, py]) => py)
    expect(line.map(([, py]) => py)).toEqual([ground, ground])
    expect(ridges.filter((_, at) => at % 3 !== 1).every(([, py]) => py === ground)).toBe(true)
    expect(ground).toBeLessThan(y + height)
    expect(Math.max(...peaks)).toBeLessThan(ground)
    expect(Math.min(...peaks)).toBeGreaterThan(y)
    expect(new Set(peaks).size).toBeGreaterThan(1)
    expect([...ridges, ...line].every(([px]) => px > x && px < x + width)).toBe(true)
  })
})
