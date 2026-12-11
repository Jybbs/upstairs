import { disableAutoUnmount } from '@vue/test-utils'
import { afterEach, vi }      from 'vitest'

/**
 * Resets the library's one-time unmount switch before each test file, which a
 * shared module registry would otherwise carry into the next file that enables
 * it.
 */
disableAutoUnmount()

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
