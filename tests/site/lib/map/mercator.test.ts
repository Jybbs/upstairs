import { describe, expect, it } from 'vitest'

import * as mercator from '../../../../docs/.vitepress/lib/map/mercator.ts'
import { FLOORS, reliefRamp } from '../../../../docs/.vitepress/lib/map/style.ts'
import { SCHEMES } from '../../../../docs/.vitepress/lib/site/palette.ts'

describe('the view', () => {
  const view = new mercator.View()
  view.set(1000, 600, 2, 170, 0)

  it('places the center at the middle of the view', () => {
    expect(view.column(170)).toBeCloseTo(500)
    expect(view.row(0)).toBeCloseTo(300)
  })
  it.each([
    [170, -170, 500 + (20 / 360) * 2048],
    [-170, 170, 500 - (20 / 360) * 2048]
  ])('keeps a longitude past the antimeridian beside a center at %f', (center, longitude, column) => {
    const across = new mercator.View()
    across.set(1000, 600, 2, center, 0)
    expect(across.column(longitude)).toBeCloseTo(column)
  })
  it.each([
    [0, 1],
    [60, 2]
  ])('spreads a kilometer at latitude %f over %f times its pixels at the equator', (latitude, factor) =>
    expect(view.scale(latitude)).toBeCloseTo((factor * 2048) / 40075.017)
  )
  it.each([
    [-5, 10, 0, false],
    [-5, 10, 10, true],
    [1000, 600, 0, true],
    [1001, 300, 0, false]
  ])('reads the point at %f, %f with a margin of %f as inside: %s', (x, y, margin, inside) =>
    expect(view.inside(x, y, margin)).toBe(inside)
  )
  it.each([
    ['a line from left to right of the view', -50, 300, 1050, 310, true],
    ['a line from corner to corner past the view', -50, 650, 1050, -50, true],
    ['a line ending inside the view', 500, 300, 2000, 300, true],
    ['a point inside the view', 500, 300, 500, 300, true],
    ['a line along the left edge', 0, -50, 0, 650, true],
    ['a line touching a corner', 900, -100, 1100, 100, true],
    ['a line stopping short of the view', -500, 300, -1, 300, false],
    ['a line passing beyond a corner', 900, -200, 1200, 100, false],
    ['a point outside the view', 1001, 300, 1001, 300, false],
    ['an upright line beside the view', 1001, -50, 1001, 650, false],
    ['a level line below the view', -50, 700, 1050, 700, false],
    ['an upright line below the view', 500, 700, 500, 900, false]
  ])('reads %s as crossing it: %s', (_, fromX, fromY, toX, toY, crosses) => {
    expect(view.crosses(fromX, fromY, toX, toY)).toBe(crosses)
  })
  it('maps the world edges', () => {
    expect(mercator.xOf(-180)).toBe(0)
    expect(mercator.yOf(0)).toBeCloseTo(0.5)
  })
})

describe('a box', () => {
  const box = { bottom: 40, left: 10, right: 30, top: 20 }

  it.each([
    ['a line through its middle', 0, 30, 40, 30, true],
    ['a line passing above it', 0, 10, 40, 10, false],
    ['a line stopping short of it', 0, 30, 9, 30, false]
  ])('reads %s as crossing it: %s', (_, fromX, fromY, toX, toY, crosses) =>
    expect(mercator.crossesBox(box, fromX, fromY, toX, toY)).toBe(crosses)
  )
  it.each([
    ['a box overlapping it', { bottom: 50, left: 25, right: 35, top: 35 }, true],
    ['a box touching its edge', { bottom: 40, left: 30, right: 50, top: 20 }, false]
  ])('reads %s as meeting it: %s', (_, other, meets) => expect(mercator.meets(box, other)).toBe(meets))
  it('stands round its middle by half its width and half its height', () =>
    expect(mercator.boxAround(20, 30, 10, 10)).toEqual(box))
  it('grows by the same pixels on every side', () =>
    expect(mercator.grown(box, 2)).toEqual({ bottom: 42, left: 8, right: 32, top: 18 }))
})

describe('the relief ramp', () => {
  it('rises strictly, as an interpolation requires', () => {
    const ramp = reliefRamp(SCHEMES.day.bands) as unknown[]
    const stops = ramp.slice(3).filter(value => typeof value === 'number')
    expect(stops.length).toBe(FLOORS.length * 2)
    expect(stops.slice(1).filter((stop, index) => stop <= stops[index])).toStrictEqual([])
  })
})
