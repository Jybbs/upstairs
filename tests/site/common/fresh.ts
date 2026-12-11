import { disableAutoUnmount } from '@vue/test-utils'

/**
 * Resets the library's one-time unmount switch before each test file, which a
 * shared module registry would otherwise carry into the next file that enables
 * it.
 */
disableAutoUnmount()
