// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { followFootnotes } from '../../../../docs/.vitepress/lib/site/landing.ts'

const MARKER = (n: string) => `<sup class="footnote-ref"><a href="#footnote1">1</a>`
                            + `<a class="footnote-anchor" id="footnote-ref1${n}"></a></sup>`
const RETURN = (n: string) => `<a href="#footnote-ref1${n}" class="footnote-backref">↑</a>`

let page: Document
let landers: EventListenerOrEventListenerObject[]

const marked = () => [...page.querySelectorAll('.is-target')].map(node => node.id || node.tagName)
const follow = (selector: string) => {
  const link = page.querySelector<HTMLAnchorElement>(selector)!
  link.click()
  location.hash = link.getAttribute('href')!
  dispatchEvent(new HashChangeEvent('hashchange'))
  vi.advanceTimersToNextFrame()
}

beforeEach(() => {
  vi.useFakeTimers()
  landers = []
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((...args: Parameters<typeof add>) => {
    if (args[0] === 'hashchange') landers.push(args[1])
    add(...args)
  })
  page = document.implementation.createHTMLDocument()
  page.body.innerHTML = `<p>A${MARKER('')} and B${MARKER(':1')}.</p><section class="footnotes"><ol>`
                      + '<li id="footnote1" class="footnote-item" tabindex="-1">Entry.'
                      + `<span class="fn-backs">${RETURN('')}${RETURN(':1')}</span></li></ol></section>`
  location.hash = '#footnote1'
  followFootnotes(page)
})

afterEach(() => {
  vi.useRealTimers()
  location.hash = ''
  landers.forEach(listener => removeEventListener('hashchange', listener))
})

it('marks the entry the address lands on as the page loads', () => {
  vi.advanceTimersToNextFrame()
  expect(marked()).toEqual(['footnote1'])
})

it('marks the entry a marker leads to and the return back to that marker', () => {
  follow('a[href="#footnote1"]:first-child')
  expect(marked()).toEqual(['footnote1'])
  expect([...page.querySelectorAll('[aria-current]')].map(node => node.getAttribute('href')))
    .toEqual(['#footnote-ref1'])
})

it('marks the marker a return leads to and clears the entry', () => {
  follow('a[href="#footnote-ref1:1"]')
  expect(marked()).toEqual(['SUP'])
  expect(page.querySelector('[aria-current]')).toBeNull()
})

it('moves the focus the router gives a marker anchor to the marker link', () => {
  const anchor = page.getElementById('footnote-ref1')!
  anchor.tabIndex = -1
  anchor.focus()
  expect(page.activeElement).toBe(anchor.parentElement!.querySelector('a'))
})
