import { Resvg } from '@resvg/resvg-js'
import { describe, expect, it } from 'vitest'

import MARK from '../../../../docs/.vitepress/lib/site/mark.json' with { type: 'json' }
import * as mark from '../../../../docs/.vitepress/lib/site/mark.ts'
import { SCHEMES, type SchemeName } from '../../../../docs/.vitepress/lib/site/palette.ts'
import { README, publicOf } from '../../common/shipped.ts'

const DRAWINGS = [
  { drawing: 'the word’s drawing alone', height: 69.7, outlined: false, u: MARK.word },
  { drawing: 'the word’s drawing over the outline', height: 69.6, outlined: true, u: MARK.word },
  { drawing: 'the word’s drawing over the outline', height: 29.1, outlined: true, u: MARK.word },
  { drawing: 'the 16 px drawing over the outline', height: 29, outlined: true, u: MARK.s16.d }
]
const NAMEPLATE = { text: 'Upstairs. Every active satellite above a spot you choose.', width: 900 }
const NAMES = Object.keys(SCHEMES) as SchemeName[]
const WORDS = [
  { drawn: mark.drawnWordOf, word: 'the settled word' },
  { drawn: mark.fadedWordOf, word: 'the faded word' }
]
const DRAWN = DRAWINGS.flatMap(drawing => WORDS.map(word => ({ ...drawing, ...word })))

const sizeOf = (svg: string) => {
  const [, width, height] = svg.match(/ width="([\d.]+)" height="([\d.]+)"/)!.map(Number)
  return { height: height!, width: width! }
}

describe('the word', () => {
  it.each(DRAWN)('sets the U of $word at $height px in $drawing', ({ drawn, height, outlined, u }) => {
    const word = drawn(height, '#000000', '#ffffff')
    expect(word).toContain(`d="${u}"`)
    expect(word.includes(`d="${MARK.capital}"`)).toBe(outlined)
  })
  it.each(WORDS)('sets the U of $word in its own color', ({ drawn }) =>
    expect(drawn(72, '#000000', '#ffffff')).toContain(`d="${MARK.word}" fill="#ffffff"`)
  )
  it('sets the settled word’s lowercase and tittle in ink', () =>
    expect(mark.drawnWordOf(72, '#000000', '#ffffff')).toContain(
      `<path d="${MARK.lowercase}${MARK.tittle}" fill="#000000"/>`
    ))
  it('fills the faded word’s lowercase from the U’s color to ink across the p to the a', () => {
    const faded = mark.fadedWordOf(72, '#000000', '#ffffff')
    expect(faded).toContain(`x1="${MARK.fade.from}" x2="${MARK.fade.to}" y1="0" y2="0"`)
    expect(faded).toMatch(/<stop offset="0" stop-color="#ffffff"\/><stop offset="1" stop-color="#000000"\/>/)
    expect(faded).toContain(`<path d="${MARK.lowercase}" fill="url(#fade)"/>`)
  })
  it('sets the faded word’s tittle in the U’s color', () =>
    expect(mark.fadedWordOf(72, '#000000', '#ffffff')).toContain(`<path d="${MARK.tittle}" fill="#ffffff"/>`))
})

describe('the files the repository ships', () => {
  it('ships the favicon the mark draws', () => expect(publicOf('favicon.svg')).toBe(mark.faviconOf()))
  it.each(NAMES)('ships the wordmark in the %s scheme', scheme =>
    expect(publicOf(`wordmark-${scheme}.svg`)).toBe(mark.wordmarkOf(scheme))
  )
  it.each(NAMES)('fades the wordmark in the %s scheme as the cards draw it', scheme => {
    const word = mark.wordmarkOf(scheme)
    expect(word).toContain(mark.fadedWordOf(sizeOf(word).height, SCHEMES[scheme].ink, SCHEMES[scheme].u))
  })
  it.each(NAMES)('sets the wordmark in the %s scheme between 480 and 640 px wide', scheme => {
    const { width } = sizeOf(mark.wordmarkOf(scheme))
    expect(width).toBeGreaterThanOrEqual(480)
    expect(width).toBeLessThanOrEqual(640)
  })
  it('opens the README on the nameplate of the scheme its reader takes', () =>
    expect(README.slice(0, README.indexOf('</picture>'))).toBe(
      '<div align="center">\n<picture>\n' +
        '  <source media="(prefers-color-scheme: dark)" srcset="../docs/public/nameplate-night.svg">\n' +
        `  <img src="../docs/public/nameplate-day.svg" alt="${NAMEPLATE.text}" width="${NAMEPLATE.width}">\n`
    ))
  it('closes the README’s opening block on the nameplate and a row of three badges', () => {
    const block = README.slice(README.indexOf('</picture>') + '</picture>'.length, README.indexOf('</div>'))
    expect(block.split('\n').filter(line => line && !line.startsWith('[!['))).toEqual([])
    expect(Bun.markdown.html(block).match(/<a [^>]*>\s*<img /g)).toHaveLength(3)
  })
  it('opens the README’s sections on their emoji in order', () =>
    expect(README.match(/^## \S+/gmu)).toEqual(['## 🛰️', '## 📍', '## ⌨️', '## ©️']))
  it.each(NAMES)('colors the favicon’s U as the %s scheme colors the word’s', scheme =>
    expect(mark.faviconOf()).toContain(`fill:${SCHEMES[scheme].u}`)
  )

  describe.each(NAMES)('the nameplate in the %s scheme', scheme => {
    const plate = publicOf(`nameplate-${scheme}.svg`)
    const [moving] = plate.match(/@media \(prefers-reduced-motion:no-preference\)\{(?:[^{}]+\{[^{}]*\})+\}/)!
    const [root] = plate.match(/^<svg [^>]*>/)!
    const [word] = plate.match(/(?<!^)<svg [^>]*>.*?<\/svg>/s)!
    const [fade = ''] = word.match(/<linearGradient id="fade"[^>]*>.*?<\/linearGradient>/s) ?? []
    const rules = [...moving.matchAll(/\.(\w+)\{animation:(\w+) ([^}]+)\}/g)]
    const animations = rules.map(([, target, key, timing]) => ({ key, target, timing }))
    const loops = [...plate.matchAll(/@keyframes (\w+)\{(.+?\})\}/g)]
    const keyframes = new Map(loops.map(([, key, body]) => [key, body]))
    const rects = [...plate.matchAll(/<rect [^>]* fill="([^"]+)"[^>]* class="(\w+)"/g)]
    const segments = new Map(rects.map(([, fill, target]) => [target, fill]))
    const turning = animations.filter(({ target }) => segments.has(target))

    /**
     * Reads the degrees a frame’s style turns a segment clockwise from straight
     * up, whatever length the frame draws it at.
     */
    const angleOf = (style: string) => {
      const [, x, y] = style.match(/matrix\(([-\d.]+),([-\d.]+)/) ?? []
      return x === undefined ? undefined : (Math.atan2(Number(x), -Number(y)) * 180) / Math.PI
    }

    const framesOf = (key: string) =>
      [...(keyframes.get(key) ?? '').matchAll(/([^{}]+)\{([^}]+)\}/g)].map(([, times, style]) => ({
        style: style!,
        times: times!.split(',')
      }))

    const opacityOf = (style: string) => {
      const [, opacity] = style.match(/opacity:([\d.]+)/) ?? []
      return opacity === undefined ? undefined : Number(opacity)
    }

    const rgbOf = (color: 'ink' | 'u') => `rgb(${Buffer.from(SCHEMES[scheme][color].slice(1), 'hex').join(', ')})`

    /**
     * Reads the frames of one loop that set a value, each beside its time in
     * percent and in time order, where `read` returns `undefined` for a style
     * setting none.
     */
    const trackOf = (key: string, read: (style: string) => number | undefined) =>
      framesOf(key)
        .flatMap(({ style, times }) => {
          const value = read(style)
          return value === undefined ? [] : times.map(time => ({ time: Number.parseFloat(time), value }))
        })
        .sort((a, b) => a.time - b.time)

    /**
     * Sums the degrees a segment turns through one loop, or with `hidden` off
     * only the turn between two frames where its opacity is above zero at
     * either one.
     */
    const turnOf = (key: string, hidden = true) => {
      const angles = trackOf(key, angleOf)
      const opacities = trackOf(key, opacityOf)
      const times = [...new Set([...angles, ...opacities].map(({ time }) => time))].sort((a, b) => a - b)
      return times.slice(1).reduce((turn, to, at) => {
        const from = times[at]!
        const seen = hidden || valueAt(opacities, from) > 0 || valueAt(opacities, to) > 0
        return seen ? turn + Math.abs(valueAt(angles, to) - valueAt(angles, from)) : turn
      }, 0)
    }

    /**
     * Reads a track’s value at a time, linear between the frames on either side
     * as the loop’s linear timing draws it, and zero where no frame sets one.
     */
    const valueAt = (track: ReturnType<typeof trackOf>, time: number) => {
      const next = track.findIndex(frame => frame.time >= time)
      const to = track.at(next)
      const from = track[next - 1] ?? to
      if (!from || !to || to.time <= from.time) return to?.value ?? 0
      return from.value + ((to.value - from.value) * (time - from.time)) / (to.time - from.time)
    }

    const ink = rgbOf('ink')
    const u = rgbOf('u')
    const parts = [
      { drawn: `d="${MARK.capital}" fill-opacity="0.3" fill="${u}"`, part: 'the outline in the U’s color' },
      { drawn: `d="${MARK.word}" fill-rule="evenodd" fill="${u}"`, part: 'the U in the U’s color' },
      { drawn: `d="${MARK.lowercase}" fill="url(#fade)"`, part: 'the lowercase in the fade' },
      { drawn: `d="${MARK.tittle}" fill="${u}"`, part: 'the tittle in the U’s color' }
    ]
    const sightlines = [...new Set(segments.values())].map(fill => ({
      fill,
      turns: turning.filter(({ target }) => segments.get(target) === fill).map(({ key }) => turnOf(key))
    }))
    const stops = [
      { drawn: `<stop offset="0" stop-color="${u}"`, stop: 'opening on the U’s color' },
      { drawn: `<stop offset="1" stop-color="${ink}"`, stop: 'closing on ink' }
    ]

    it('carries the README’s width and text', () => {
      expect(sizeOf(root).width).toBe(NAMEPLATE.width)
      expect(root).toContain(`role="img" aria-label="${NAMEPLATE.text}"`)
    })

    it('sets its view box on the whole of its own size', () => {
      const { height, width } = sizeOf(root)
      expect(root).toContain(`viewBox="0 0 ${width} ${height}"`)
    })

    it.each(parts)('draws its word with $part of its own scheme', ({ drawn }) => expect(word).toContain(drawn))

    it.each(stops)('fills its lowercase from a fade $stop', ({ drawn }) => expect(fade).toContain(drawn))

    it('reads no script, font, or picture from outside its file', () =>
      expect(plate).not.toMatch(/<(?:script|image|foreignObject)|@import|@font-face|href=|url\((?!#)/))

    it('draws a single two-pixel border without a shadow', () => {
      const edges = plate.match(/<rect [^>]* stroke="[^"]+"[^>]*>/g)
      expect(edges).toHaveLength(1)
      const edge = edges![0]!
      expect(edge).toContain(`width="${NAMEPLATE.width}" height="${sizeOf(root).height}"`)
      expect(edge).toContain('vector-effect="non-scaling-stroke"')
      expect(edge).toMatch(/stroke="rgb\(/)
      // Only the inner half of the stroke lies inside the viewport.
      expect(Number(edge.match(/stroke-width="([\d.]+)"/)?.[1]) / 2).toBe(2)
      expect(plate).not.toMatch(/filter|shadow/i)
    })

    it('binds every animation to its drawing, including all six sightline segments', () => {
      const targets = [...plate.matchAll(/ class="(\w+)"/g)].map(([, target]) => target)
      expect(segments.size).toBe(6)
      expect(animations.map(({ target }) => target).sort()).toEqual(targets.sort())
    })

    it('moves each sightline segment along a distinct path', () => {
      const paths = turning
        .map(({ key }) => keyframes.get(key)?.match(/matrix\([^)]+\)/g) ?? [])
        .filter(path => new Set(path).size > 1)
        .map(path => path.join(''))
      expect(new Set(paths).size).toBe(segments.size)
    })

    it.each(turning)('brings sightline segment $target into view and turns it there', ({ key }) => {
      expect(Math.max(...trackOf(key, opacityOf).map(({ value }) => value))).toBeGreaterThan(0)
      expect(turnOf(key, false)).toBeGreaterThan(0)
    })

    it.each(sightlines)('turns the two segments of the $fill sightline together', ({ turns }) => {
      expect(turns).toHaveLength(2)
      // Two segments of one sightline differ by under 2 degrees in the frames each samples.
      expect(Math.abs(turns[0]! - turns[1]!)).toBeLessThan(2)
    })

    it('turns its three sightlines, each a pair of segments in one color, at three speeds', () => {
      expect(sightlines).toHaveLength(3)
      // Zero stands for a sightline that never turns.
      const speeds = [0, ...sightlines.map(({ turns }) => Math.min(...turns))].sort((a, b) => a - b)
      expect(Math.min(...speeds.slice(1).map((speed, at) => speed - speeds[at]!))).toBeGreaterThan(10)
    })

    it.each(animations)('loops $target every 9 seconds without a jump', ({ key, timing }) => {
      expect(timing).toBe('9000ms linear infinite')
      const frames = framesOf(key)
      expect(frames.length).toBeGreaterThan(1)
      const at = (time: string) => frames.flatMap(({ style, times }) => (times.includes(time) ? [style] : []))
      expect(at('0%')).toHaveLength(1)
      expect(at('100%')).toEqual(at('0%'))
    })

    it('stands still where reduced motion is asked for', () =>
      expect(plate.replace(moving, '')).not.toMatch(/animation|<animate|<set/))
  })

  describe('the touch icon', () => {
    const touch = new Resvg(mark.touchIconOf(), { font: { loadSystemFonts: false } }).render()
    const hexOf = (value: number) => value.toString(16).padStart(2, '0')
    const pixel = (x: number, y: number) => {
      const at = (y * touch.width + x) * 4
      return `#${[...touch.pixels.subarray(at, at + 3)].map(hexOf).join('')}`
    }

    it('renders a tile the size iOS takes', () =>
      expect([touch.width, touch.height]).toEqual([mark.TOUCH.size, mark.TOUCH.size]))

    it('fills every corner with the Daylight U, leaving no pixel transparent', () => {
      const last = mark.TOUCH.size - 1
      expect([pixel(0, 0), pixel(last, 0), pixel(0, last), pixel(last, last)]).toEqual(Array(4).fill(SCHEMES.day.u))
    })

    it('knocks the favicon’s drawing out of the ground in the Daylight page’s color', () => {
      expect(mark.touchIconOf()).toContain(`<path d="${MARK.s16.d}" fill="${SCHEMES.day.page}"`)
      expect(mark.touchIconOf()).toContain(`viewBox="${MARK.s16.box}"`)
    })

    it('centers the drawing on the tile', () =>
      expect(mark.touchIconOf()).toContain(`x="${(mark.TOUCH.size - mark.TOUCH.mark) / 2}"`))
  })
})
