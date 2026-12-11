import { disableAutoUnmount }                 from '@vue/test-utils'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'

/**
 * Resets the library's one-time unmount switch before each test file, which a
 * shared module registry would otherwise carry into the next file that enables
 * it.
 */
disableAutoUnmount()

const opening = { address: '', body: [] as Node[], head: [] as Node[] }

beforeAll(() => {
  if (typeof document === 'undefined') return
  opening.address = location.href
  opening.body    = [...document.body.childNodes]
  opening.head    = [...document.head.childNodes]
})

afterAll(() => {
  if (typeof document === 'undefined') return
  history.replaceState(null, '', opening.address)
  document.body.replaceChildren(...opening.body)
  document.head.replaceChildren(...opening.head)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
